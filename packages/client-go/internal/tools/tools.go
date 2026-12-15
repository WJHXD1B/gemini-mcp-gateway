package tools

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/gemini-mcp/client-go/internal/diff"
	"github.com/gemini-mcp/client-go/internal/protocol"
	"github.com/gemini-mcp/client-go/internal/security"
)

const (
	maxReadBytes      = 512 * 1024
	maxMediaBytes     = 700 * 1024
	maxCmdOutputBytes = 128 * 1024
)

func detectMediaFormat(filePath string) (string, string, bool) {
	switch strings.ToLower(filepath.Ext(filePath)) {
	case ".png":
		return "image", "image/png", true
	case ".jpg", ".jpeg":
		return "image", "image/jpeg", true
	case ".gif":
		return "image", "image/gif", true
	case ".webp":
		return "image", "image/webp", true
	case ".bmp":
		return "image", "image/bmp", true
	case ".mp3":
		return "audio", "audio/mpeg", true
	case ".wav":
		return "audio", "audio/wav", true
	case ".ogg":
		return "audio", "audio/ogg", true
	case ".m4a":
		return "audio", "audio/mp4", true
	case ".flac":
		return "audio", "audio/flac", true
	case ".aac":
		return "audio", "audio/aac", true
	case ".pdf":
		return "resource", "application/pdf", true
	default:
		return "", "", false
	}
}

func looksBinary(data []byte) bool {
	limit := len(data)
	if limit > 8192 {
		limit = 8192
	}
	return bytes.IndexByte(data[:limit], 0) >= 0
}

var ignoredDirs = map[string]bool{
	".git":         true,
	"node_modules": true,
	".next":        true,
	".wrangler":    true,
	"dist":         true,
	".turbo":       true,
}

type limitedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
	max int
}

func (l *limitedBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	remaining := l.max - l.buf.Len()
	if remaining > 0 {
		if len(p) > remaining {
			l.buf.Write(p[:remaining])
		} else {
			l.buf.Write(p)
		}
	}
	return len(p), nil
}

func (l *limitedBuffer) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.buf.String()
}

func getString(args map[string]any, key string) string {
	if args == nil {
		return ""
	}
	if v, ok := args[key].(string); ok {
		return v
	}
	return ""
}

func getBool(args map[string]any, key string, fallback bool) bool {
	if args == nil {
		return fallback
	}
	if v, ok := args[key].(bool); ok {
		return v
	}
	return fallback
}

func getStringSlice(args map[string]any, key string) []string {
	if args == nil {
		return nil
	}
	raw, ok := args[key].([]any)
	if !ok {
		if strs, ok := args[key].([]string); ok {
			return strs
		}
		return nil
	}
	out := make([]string, 0, len(raw))
	for _, item := range raw {
		if s, ok := item.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

func getInt(args map[string]any, key string, fallback int) (int, bool) {
	if args == nil {
		return fallback, false
	}
	switch v := args[key].(type) {
	case float64:
		return int(v), true
	case int:
		return v, true
	case int64:
		return int(v), true
	default:
		return fallback, false
	}
}

func runProcess(ctx context.Context, cwd, name string, arg ...string) (int, string, string, int64) {
	start := time.Now()
	cmd := exec.CommandContext(ctx, name, arg...)
	cmd.Dir = cwd
	configureProcessGroup(cmd)
	var stdout limitedBuffer
	var stderr limitedBuffer
	stdout.max = maxCmdOutputBytes
	stderr.max = maxCmdOutputBytes
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	err := cmd.Run()
	durationMs := time.Since(start).Milliseconds()

	exitCode := 0
	errText := strings.TrimSpace(stderr.String())

	if ctx.Err() == context.DeadlineExceeded {
		exitCode = 124
		errText = strings.TrimSpace(errText + "\n[Timed out]")
	} else if err != nil {
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			exitCode = exitErr.ExitCode()
		} else {
			exitCode = 1
			errText = strings.TrimSpace(errText + "\n" + err.Error())
		}
	}
	return exitCode, stdout.String(), errText, durationMs
}

func execShellCommand(command, cwd string, timeoutMs int) (int, string, string, int64) {
	if timeoutMs <= 0 {
		timeoutMs = 60000
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(timeoutMs)*time.Millisecond)
	defer cancel()

	if runtime.GOOS == "windows" {
		return runProcess(ctx, cwd, "cmd", "/C", command)
	}
	return runProcess(ctx, cwd, "sh", "-c", command)
}

func detectGitBranch(dirPath string) *string {
	info, err := os.Stat(dirPath)
	if err != nil || !info.IsDir() {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	code, out, _, _ := runProcess(ctx, dirPath, "git", "rev-parse", "--abbrev-ref", "HEAD")
	if code == 0 {
		branch := strings.TrimSpace(out)
		if branch != "" {
			return &branch
		}
	}
	return nil
}

func globToRegex(pattern string) (*regexp.Regexp, error) {
	var b strings.Builder
	b.WriteString("(?i)^")
	for i := 0; i < len(pattern); i++ {
		c := pattern[i]
		if c == '*' {
			if i+1 < len(pattern) && pattern[i+1] == '*' {
				b.WriteString(".*")
				i++
			} else {
				b.WriteString("[^/]*")
			}
		} else if c == '?' {
			b.WriteByte('.')
		} else {
			b.WriteString(regexp.QuoteMeta(string(c)))
		}
	}
	b.WriteByte('$')
	return regexp.Compile(b.String())
}

type walkDirFrame struct {
	abs string
	rel string
}

func walkFiles(rootDir string, fn func(absPath, relPath string) bool) {
	stack := []walkDirFrame{{abs: rootDir, rel: ""}}
	for len(stack) > 0 {
		current := stack[len(stack)-1]
		stack = stack[:len(stack)-1]

		entries, err := os.ReadDir(current.abs)
		if err != nil {
			continue
		}
		sort.Slice(entries, func(i, j int) bool {
			return entries[i].Name() < entries[j].Name()
		})

		// Push subdirectories in reverse so popping processes in sorted order
		var subdirs []walkDirFrame
		for _, entry := range entries {
			name := entry.Name()
			if ignoredDirs[name] {
				continue
			}
			nextAbs := filepath.Join(current.abs, name)
			nextRel := name
			if current.rel != "" {
				nextRel = current.rel + "/" + name
			}
			if entry.IsDir() {
				subdirs = append(subdirs, walkDirFrame{abs: nextAbs, rel: nextRel})
			} else if entry.Type().IsRegular() {
				if !fn(nextAbs, nextRel) {
					return
				}
			}
		}
		for i := len(subdirs) - 1; i >= 0; i-- {
			stack = append(stack, subdirs[i])
		}
	}
}

func errResp(requestID string, err error) protocol.ToolResponsePayload {
	return protocol.ToolResponsePayload{
		Type:      "tool_response",
		RequestID: requestID,
		OK:        false,
		Error:     err.Error(),
	}
}

func HandleToolRequest(req protocol.ToolRequestPayload) protocol.ToolResponsePayload {
	switch req.Tool {
	case "scan_skills":
		autoDiscover := getBool(req.Args, "autoDiscover", true)
		customPaths := getStringSlice(req.Args, "customPaths")
		return protocol.ToolResponsePayload{
			Type:      "tool_response",
			RequestID: req.RequestID,
			OK:        true,
			Result:    ScanSkills(autoDiscover, customPaths),
		}

	case "read_skill":
		name := getString(req.Args, "name")
		skillDir := getString(req.Args, "skillDir")
		relFile := getString(req.Args, "file")
		result, err := ReadSkillFile(name, skillDir, relFile)
		if err != nil {
			return errResp(req.RequestID, err)
		}
		return protocol.ToolResponsePayload{
			Type:      "tool_response",
			RequestID: req.RequestID,
			OK:        true,
			Result:    result,
		}

	case "verify_workspace":
		target := getString(req.Args, "path")
		realPath, err := security.ResolveRealPathSafe(target)
		if err != nil {
			return errResp(req.RequestID, err)
		}
		info, statErr := os.Stat(realPath)
		exists := statErr == nil && info.IsDir()
		var branch *string
		if exists {
			branch = detectGitBranch(realPath)
		}
		return protocol.ToolResponsePayload{
			Type:      "tool_response",
			RequestID: req.RequestID,
			OK:        true,
			Result: map[string]any{
				"exists":       exists,
				"resolvedPath": realPath,
				"gitBranch":    branch,
			},
		}

	case "get_system_info":
		hostname, _ := os.Hostname()
		cwd, _ := os.Getwd()
		homeDir, _ := os.UserHomeDir()
		wsSummaries := make([]map[string]any, 0, len(req.Workspaces))
		for _, w := range req.Workspaces {
			wsSummaries = append(wsSummaries, map[string]any{
				"id":      w.ID,
				"name":    w.Name,
				"path":    w.Path,
				"enabled": w.Enabled,
			})
		}
		return protocol.ToolResponsePayload{
			Type:      "tool_response",
			RequestID: req.RequestID,
			OK:        true,
			Result: map[string]any{
				"hostname":    hostname,
				"platform":    runtime.GOOS,
				"arch":        runtime.GOARCH,
				"nodeVersion": runtime.Version(),
				"pid":         os.Getpid(),
				"cwd":         cwd,
				"homeDir":     homeDir,
				"workspaces":  wsSummaries,
			},
		}

	case "list_dir":
		target, err := security.ResolveSafePath(getString(req.Args, "path"), getString(req.Args, "workspace"), req.Workspaces)
		if err != nil {
			return errResp(req.RequestID, err)
		}
		includeHidden := getBool(req.Args, "include_hidden", false)
		entries, err := os.ReadDir(target.ResolvedPath)
		if err != nil {
			return errResp(req.RequestID, err)
		}
		sort.Slice(entries, func(i, j int) bool {
			di := entries[i].IsDir()
			dj := entries[j].IsDir()
			if di != dj {
				return di
			}
			return entries[i].Name() < entries[j].Name()
		})
		items := make([]map[string]any, 0, len(entries))
		for _, e := range entries {
			if !includeHidden && strings.HasPrefix(e.Name(), ".") {
				continue
			}
			kind := "file"
			if e.IsDir() {
				kind = "dir"
			} else if e.Type()&os.ModeSymlink != 0 {
				kind = "symlink"
			}
			var size int64
			if kind == "file" {
				if info, err := e.Info(); err == nil {
					size = info.Size()
				}
			}
			items = append(items, map[string]any{
				"name": e.Name(),
				"type": kind,
				"size": size,
			})
		}
		return protocol.ToolResponsePayload{
			Type:      "tool_response",
			RequestID: req.RequestID,
			OK:        true,
			Result: map[string]any{
				"path":      target.ResolvedPath,
				"workspace": target.Workspace.Name,
				"entries":   items,
			},
		}

	case "find_files":
		target, err := security.ResolveSafePath(getString(req.Args, "path"), getString(req.Args, "workspace"), req.Workspaces)
		if err != nil {
			return errResp(req.RequestID, err)
		}
		pattern := strings.TrimSpace(getString(req.Args, "pattern"))
		maxResults, _ := getInt(req.Args, "max_results", 100)
		if maxResults < 1 {
			maxResults = 1
		} else if maxResults > 500 {
			maxResults = 500
		}
		var rx *regexp.Regexp
		if pattern != "" {
			globPat := pattern
			if !strings.ContainsAny(pattern, "*?") {
				globPat = "*" + pattern + "*"
			}
			rx, err = globToRegex(globPat)
			if err != nil {
				return errResp(req.RequestID, err)
			}
		}
		var files []string
		walkFiles(target.ResolvedPath, func(absPath, relPath string) bool {
			if rx == nil || rx.MatchString(filepath.Base(relPath)) || rx.MatchString(relPath) {
				files = append(files, absPath)
			}
			return len(files) < maxResults
		})
		return protocol.ToolResponsePayload{
			Type:      "tool_response",
			RequestID: req.RequestID,
			OK:        true,
			Result: map[string]any{
				"root":  target.ResolvedPath,
				"count": len(files),
				"files": files,
			},
		}

	case "read_file":
		target, err := security.ResolveSafePath(getString(req.Args, "path"), getString(req.Args, "workspace"), req.Workspaces)
		if err != nil {
			return errResp(req.RequestID, err)
		}
		info, err := os.Stat(target.ResolvedPath)
		if err != nil {
			return errResp(req.RequestID, err)
		}
		if info.IsDir() {
			return errResp(req.RequestID, fmt.Errorf("'%s' is not a file", target.ResolvedPath))
		}
		if mediaType, mimeType, isMedia := detectMediaFormat(target.ResolvedPath); isMedia {
			if info.Size() > maxMediaBytes {
				return errResp(req.RequestID, fmt.Errorf("Media file is %d bytes (> %d bytes WebSocket relay limit). Resize/compress it or inspect via run_command.", info.Size(), maxMediaBytes))
			}
			rawBytes, err := os.ReadFile(target.ResolvedPath)
			if err != nil {
				return errResp(req.RequestID, err)
			}
			return protocol.ToolResponsePayload{
				Type:      "tool_response",
				RequestID: req.RequestID,
				OK:        true,
				Result: map[string]any{
					"path":      target.ResolvedPath,
					"encoding":  "base64",
					"mediaType": mediaType,
					"mimeType":  mimeType,
					"sizeBytes": len(rawBytes),
					"data":      base64.StdEncoding.EncodeToString(rawBytes),
				},
			}
		}
		startLine, hasStart := getInt(req.Args, "start_line", 1)
		if info.Size() > maxReadBytes && !hasStart {
			return errResp(req.RequestID, fmt.Errorf("File is %d bytes (> %d bytes). Pass start_line and end_line to read a range.", info.Size(), maxReadBytes))
		}
		rawBytes, err := os.ReadFile(target.ResolvedPath)
		if err != nil {
			return errResp(req.RequestID, err)
		}
		if looksBinary(rawBytes) {
			return errResp(req.RequestID, fmt.Errorf("File '%s' appears to be an unsupported binary file (%d bytes). Supported non-text formats: PNG, JPEG, GIF, WebP, BMP, PDF, MP3, WAV, OGG, M4A, FLAC, AAC.", target.ResolvedPath, len(rawBytes)))
		}
		lines := strings.Split(string(rawBytes), "\n")
		if startLine < 1 {
			startLine = 1
		}
		endLine, hasEnd := getInt(req.Args, "end_line", len(lines))
		if !hasEnd || endLine > len(lines) {
			endLine = len(lines)
		}
		var outLines []string
		if startLine <= endLine && startLine <= len(lines) {
			for i := startLine - 1; i < endLine; i++ {
				outLines = append(outLines, fmt.Sprintf("%d: %s", i+1, lines[i]))
			}
		}
		return protocol.ToolResponsePayload{
			Type:      "tool_response",
			RequestID: req.RequestID,
			OK:        true,
			Result: map[string]any{
				"path":       target.ResolvedPath,
				"totalLines": len(lines),
				"startLine":  startLine,
				"endLine":    endLine,
				"content":    strings.Join(outLines, "\n"),
			},
		}

	case "write_file":
		target, err := security.ResolveSafePath(getString(req.Args, "path"), getString(req.Args, "workspace"), req.Workspaces)
		if err != nil {
			return errResp(req.RequestID, err)
		}
		newContent := getString(req.Args, "content")
		oldBytes, readErr := os.ReadFile(target.ResolvedPath)
		existed := readErr == nil
		oldContent := ""
		if existed {
			oldContent = string(oldBytes)
		}
		if err := os.MkdirAll(filepath.Dir(target.ResolvedPath), 0o755); err != nil {
			return errResp(req.RequestID, err)
		}
		if err := os.WriteFile(target.ResolvedPath, []byte(newContent), 0o644); err != nil {
			return errResp(req.RequestID, err)
		}
		op := "create"
		summary := "Created " + target.RelativePath
		if existed {
			op = "write"
			summary = "Overwrote " + target.RelativePath
		}
		d := diff.BuildDiffPayload(target.ResolvedPath, oldContent, newContent, op, &target.Workspace, summary)
		return protocol.ToolResponsePayload{
			Type:      "tool_response",
			RequestID: req.RequestID,
			OK:        true,
			Diff:      d,
			Result: map[string]any{
				"path":      target.ResolvedPath,
				"operation": op,
				"additions": d.Additions,
				"deletions": d.Deletions,
			},
		}

	case "edit_file":
		target, err := security.ResolveSafePath(getString(req.Args, "path"), getString(req.Args, "workspace"), req.Workspaces)
		if err != nil {
			return errResp(req.RequestID, err)
		}
		oldBytes, err := os.ReadFile(target.ResolvedPath)
		if err != nil {
			return errResp(req.RequestID, fmt.Errorf("File not found: %s", target.ResolvedPath))
		}
		searchStr := getString(req.Args, "target")
		replaceStr := getString(req.Args, "replacement")
		replaceAll := getBool(req.Args, "replace_all", false)
		if searchStr == "" {
			return errResp(req.RequestID, errors.New("'target' must be a non-empty string"))
		}
		oldContent := string(oldBytes)
		count := strings.Count(oldContent, searchStr)
		if count == 0 {
			return errResp(req.RequestID, errors.New("Target text not found in file. Read the file first to verify exact whitespace."))
		}
		if !replaceAll && count > 1 {
			return errResp(req.RequestID, errors.New("Target text matched multiple locations. Include more surrounding lines or pass replace_all=true."))
		}
		var newContent string
		occurrences := count
		if replaceAll {
			newContent = strings.ReplaceAll(oldContent, searchStr, replaceStr)
		} else {
			newContent = strings.Replace(oldContent, searchStr, replaceStr, 1)
			occurrences = 1
		}
		if err := os.WriteFile(target.ResolvedPath, []byte(newContent), 0o644); err != nil {
			return errResp(req.RequestID, err)
		}
		suffix := ""
		if occurrences > 1 {
			suffix = "s"
		}
		summary := fmt.Sprintf("Edited %s (%d replacement%s)", target.RelativePath, occurrences, suffix)
		d := diff.BuildDiffPayload(target.ResolvedPath, oldContent, newContent, "edit", &target.Workspace, summary)
		return protocol.ToolResponsePayload{
			Type:      "tool_response",
			RequestID: req.RequestID,
			OK:        true,
			Diff:      d,
			Result: map[string]any{
				"path":        target.ResolvedPath,
				"occurrences": occurrences,
				"additions":   d.Additions,
				"deletions":   d.Deletions,
			},
		}

	case "delete_file":
		target, err := security.ResolveSafePath(getString(req.Args, "path"), getString(req.Args, "workspace"), req.Workspaces)
		if err != nil {
			return errResp(req.RequestID, err)
		}
		info, err := os.Stat(target.ResolvedPath)
		if err != nil {
			return errResp(req.RequestID, fmt.Errorf("File not found: %s", target.ResolvedPath))
		}
		if !info.Mode().IsRegular() {
			return errResp(req.RequestID, fmt.Errorf("'%s' is not a regular file", target.ResolvedPath))
		}
		oldBytes, err := os.ReadFile(target.ResolvedPath)
		if err != nil {
			return errResp(req.RequestID, err)
		}
		if err := os.Remove(target.ResolvedPath); err != nil {
			return errResp(req.RequestID, err)
		}
		d := diff.BuildDiffPayload(target.ResolvedPath, string(oldBytes), "", "delete", &target.Workspace, "Deleted "+target.RelativePath)
		return protocol.ToolResponsePayload{
			Type:      "tool_response",
			RequestID: req.RequestID,
			OK:        true,
			Diff:      d,
			Result:    map[string]any{"deleted": target.ResolvedPath},
		}

	case "grep_search":
		target, err := security.ResolveSafePath(getString(req.Args, "path"), getString(req.Args, "workspace"), req.Workspaces)
		if err != nil {
			return errResp(req.RequestID, err)
		}
		query := getString(req.Args, "query")
		if query == "" {
			return errResp(req.RequestID, errors.New("'query' must be non-empty"))
		}
		isRegex := getBool(req.Args, "is_regex", false)
		caseSensitive := getBool(req.Args, "case_sensitive", true)
		maxResults, _ := getInt(req.Args, "max_results", 100)
		if maxResults < 1 {
			maxResults = 1
		} else if maxResults > 300 {
			maxResults = 300
		}

		var matcher *regexp.Regexp
		if isRegex {
			pat := query
			if !caseSensitive {
				pat = "(?i)" + pat
			}
			matcher, err = regexp.Compile(pat)
			if err != nil {
				return errResp(req.RequestID, err)
			}
		}
		needleLower := strings.ToLower(query)

		matches := make([]map[string]any, 0)
		scanFile := func(filePath string) bool {
			info, err := os.Stat(filePath)
			if err != nil || info.Size() > maxReadBytes {
				return true
			}
			buf, err := os.ReadFile(filePath)
			if err != nil || bytes.IndexByte(buf, 0) != -1 {
				return true
			}
			lines := strings.Split(string(buf), "\n")
			for i, lineText := range lines {
				var hit bool
				if matcher != nil {
					hit = matcher.MatchString(lineText)
				} else if caseSensitive {
					hit = strings.Contains(lineText, query)
				} else {
					hit = strings.Contains(strings.ToLower(lineText), needleLower)
				}
				if hit {
					if len(lineText) > 300 {
						lineText = lineText[:300]
					}
					matches = append(matches, map[string]any{
						"file": filePath,
						"line": i + 1,
						"text": lineText,
					})
					if len(matches) >= maxResults {
						return false
					}
				}
			}
			return true
		}

		rootInfo, err := os.Stat(target.ResolvedPath)
		if err != nil {
			return errResp(req.RequestID, err)
		}
		if !rootInfo.IsDir() {
			scanFile(target.ResolvedPath)
		} else {
			walkFiles(target.ResolvedPath, func(absPath, _ string) bool {
				return scanFile(absPath)
			})
		}
		return protocol.ToolResponsePayload{
			Type:      "tool_response",
			RequestID: req.RequestID,
			OK:        true,
			Result: map[string]any{
				"count":   len(matches),
				"matches": matches,
			},
		}

	case "run_command":
		command := getString(req.Args, "command")
		target, err := security.ResolveSafePath(getString(req.Args, "cwd"), getString(req.Args, "workspace"), req.Workspaces)
		if err != nil {
			return errResp(req.RequestID, err)
		}
		info, err := os.Stat(target.ResolvedPath)
		if err != nil || !info.IsDir() {
			return errResp(req.RequestID, fmt.Errorf("cwd '%s' is not a directory", target.ResolvedPath))
		}
		code, stdout, stderr, dur := execShellCommand(command, target.ResolvedPath, req.CommandTimeoutMs)
		cmdRes := &protocol.CommandResultPayload{
			ExitCode:   code,
			Stdout:     stdout,
			Stderr:     stderr,
			DurationMs: dur,
			Cwd:        target.ResolvedPath,
		}
		return protocol.ToolResponsePayload{
			Type:          "tool_response",
			RequestID:     req.RequestID,
			OK:            true,
			CommandResult: cmdRes,
			Result:        cmdRes,
		}

	case "start_background_command":
		command := getString(req.Args, "command")
		target, err := security.ResolveSafePath(getString(req.Args, "cwd"), getString(req.Args, "workspace"), req.Workspaces)
		if err != nil {
			return errResp(req.RequestID, err)
		}
		info, err := os.Stat(target.ResolvedPath)
		if err != nil || !info.IsDir() {
			return errResp(req.RequestID, fmt.Errorf("cwd '%s' is not a directory", target.ResolvedPath))
		}
		jobRes, err := StartBackgroundCommand(command, target.ResolvedPath)
		if err != nil {
			return errResp(req.RequestID, err)
		}
		return protocol.ToolResponsePayload{
			Type:      "tool_response",
			RequestID: req.RequestID,
			OK:        true,
			Result:    jobRes,
		}

	case "get_command_output":
		jobID := getString(req.Args, "job_id")
		tailLines, _ := getInt(req.Args, "tail_lines", 0)
		waitMs, _ := getInt(req.Args, "wait_ms", 0)
		jobRes, err := GetCommandOutput(jobID, tailLines, waitMs)
		if err != nil {
			return errResp(req.RequestID, err)
		}
		return protocol.ToolResponsePayload{
			Type:      "tool_response",
			RequestID: req.RequestID,
			OK:        true,
			Result:    jobRes,
		}

	case "kill_command":
		jobID := getString(req.Args, "job_id")
		jobRes, err := KillCommand(jobID)
		if err != nil {
			return errResp(req.RequestID, err)
		}
		return protocol.ToolResponsePayload{
			Type:      "tool_response",
			RequestID: req.RequestID,
			OK:        true,
			Result:    jobRes,
		}

	case "git_status":
		target, err := security.ResolveSafePath(getString(req.Args, "path"), getString(req.Args, "workspace"), req.Workspaces)
		if err != nil {
			return errResp(req.RequestID, err)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		code, stdout, stderr, _ := runProcess(ctx, target.ResolvedPath, "git", "status", "--short", "--branch")
		res := protocol.ToolResponsePayload{
			Type:      "tool_response",
			RequestID: req.RequestID,
			OK:        code == 0,
			Result: map[string]any{
				"cwd":    target.ResolvedPath,
				"output": stdout,
				"stderr": stderr,
			},
		}
		if code != 0 {
			if stderr != "" {
				res.Error = stderr
			} else {
				res.Error = "git status failed"
			}
		}
		return res

	case "git_diff":
		target, err := security.ResolveSafePath(getString(req.Args, "path"), getString(req.Args, "workspace"), req.Workspaces)
		if err != nil {
			return errResp(req.RequestID, err)
		}
		info, err := os.Stat(target.ResolvedPath)
		if err != nil {
			return errResp(req.RequestID, err)
		}
		cwd := target.ResolvedPath
		gitArgs := []string{"diff"}
		if getBool(req.Args, "staged", false) {
			gitArgs = append(gitArgs, "--staged")
		}
		if !info.IsDir() {
			cwd = filepath.Dir(target.ResolvedPath)
			gitArgs = append(gitArgs, "--", target.ResolvedPath)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		code, stdout, stderr, _ := runProcess(ctx, cwd, "git", gitArgs...)
		res := protocol.ToolResponsePayload{
			Type:      "tool_response",
			RequestID: req.RequestID,
			OK:        code == 0,
			Result: map[string]any{
				"cwd":    cwd,
				"diff":   stdout,
				"stderr": stderr,
			},
		}
		if code != 0 {
			if stderr != "" {
				res.Error = stderr
			} else {
				res.Error = "git diff failed"
			}
		}
		return res

	default:
		return protocol.ToolResponsePayload{
			Type:      "tool_response",
			RequestID: req.RequestID,
			OK:        false,
			Error:     "Unsupported client tool: " + req.Tool,
		}
	}
}
