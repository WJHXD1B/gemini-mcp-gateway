package tools

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/gemini-mcp/client-go/internal/security"
)

const (
	maxScannedSkills     = 100
	maxSkillDepth        = 4
	maxSkillReadBytes    = 512 * 1024
	maxSkillDescChars    = 280
)

type scannedSkill struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Source      string `json:"source"`
	RootPath    string `json:"rootPath"`
	SkillDir    string `json:"skillDir"`
	SkillFile   string `json:"skillFile"`
}

type skillRootSpec struct {
	source string
	path   string
}

func expandHomePath(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	if trimmed == "~" || strings.HasPrefix(trimmed, "~/") || strings.HasPrefix(trimmed, `~\`) {
		home, err := os.UserHomeDir()
		if err == nil && home != "" {
			if trimmed == "~" {
				return home
			}
			return filepath.Join(home, trimmed[2:])
		}
	}
	return trimmed
}

func unquoteYAMLValue(v string) string {
	v = strings.TrimSpace(v)
	if len(v) >= 2 {
		if (v[0] == '"' && v[len(v)-1] == '"') || (v[0] == '\'' && v[len(v)-1] == '\'') {
			return strings.TrimSpace(v[1 : len(v)-1])
		}
	}
	return v
}

func parseSkillMarkdown(content string, fallbackName string) (string, string) {
	normalized := strings.TrimPrefix(strings.ReplaceAll(content, "\r\n", "\n"), "\uFEFF")
	body := normalized
	var name string
	var desc string

	if strings.HasPrefix(normalized, "---\n") {
		rest := normalized[4:]
		endIdx := strings.Index(rest, "\n---")
		if endIdx >= 0 {
			fm := rest[:endIdx]
			after := rest[endIdx+4:]
			after = strings.TrimPrefix(after, "\n")
			body = after

			lines := strings.Split(fm, "\n")
			for i := 0; i < len(lines); i++ {
				line := lines[i]
				if len(line) == 0 || line[0] == ' ' || line[0] == '\t' || strings.HasPrefix(strings.TrimSpace(line), "#") {
					continue
				}
				colon := strings.IndexByte(line, ':')
				if colon <= 0 {
					continue
				}
				key := strings.TrimSpace(line[:colon])
				val := strings.TrimSpace(line[colon+1:])

				if val == "|" || val == "|-" || val == ">" || val == ">-" {
					var blockLines []string
					for j := i + 1; j < len(lines); j++ {
						nextLine := lines[j]
						if strings.TrimSpace(nextLine) == "" {
							if len(blockLines) > 0 {
								blockLines = append(blockLines, "")
							}
							i = j
							continue
						}
						if nextLine[0] != ' ' && nextLine[0] != '\t' {
							break
						}
						blockLines = append(blockLines, strings.TrimSpace(nextLine))
						i = j
					}
					val = strings.Join(blockLines, " ")
				} else {
					val = unquoteYAMLValue(val)
				}

				switch strings.ToLower(key) {
				case "name":
					if val != "" {
						name = val
					}
				case "description":
					if val != "" {
						desc = val
					}
				}
			}
		}
	}

	if name == "" {
		name = fallbackName
	}

	if desc == "" {
		inFence := false
		for _, line := range strings.Split(body, "\n") {
			trimmed := strings.TrimSpace(line)
			if strings.HasPrefix(trimmed, "```") {
				inFence = !inFence
				continue
			}
			if inFence || trimmed == "" || strings.HasPrefix(trimmed, "#") {
				continue
			}
			desc = trimmed
			break
		}
	}

	desc = strings.Join(strings.Fields(desc), " ")
	if len([]rune(desc)) > maxSkillDescChars {
		runes := []rune(desc)
		desc = string(runes[:maxSkillDescChars-1]) + "…"
	}
	return name, desc
}

func ScanSkills(autoDiscover bool, customPaths []string) map[string]any {
	var specs []skillRootSpec
	for _, p := range customPaths {
		expanded := expandHomePath(p)
		if expanded != "" {
			specs = append(specs, skillRootSpec{source: "custom", path: expanded})
		}
	}
	if autoDiscover {
		defaults := []skillRootSpec{
			{source: "agents", path: expandHomePath("~/.agents/skills")},
			{source: "codex", path: expandHomePath("~/.codex/skills")},
			{source: "claude", path: expandHomePath("~/.claude/skills")},
			{source: "gemini", path: expandHomePath("~/.gemini/skills")},
		}
		specs = append(specs, defaults...)
	}

	seenRoots := make(map[string]bool)
	seenSkillNames := make(map[string]bool)
	var scannedRoots []string
	var skills []scannedSkill

	for _, spec := range specs {
		realRoot, err := security.ResolveRealPathSafe(spec.path)
		if err != nil {
			continue
		}
		info, err := os.Stat(realRoot)
		if err != nil || !info.IsDir() {
			continue
		}
		if seenRoots[realRoot] {
			continue
		}
		seenRoots[realRoot] = true
		scannedRoots = append(scannedRoots, realRoot)

		visitedDirs := make(map[string]bool)
		type frame struct {
			dir   string
			depth int
		}
		stack := []frame{{dir: realRoot, depth: 0}}

		for len(stack) > 0 && len(skills) < maxScannedSkills {
			cur := stack[len(stack)-1]
			stack = stack[:len(stack)-1]

			curReal, err := security.ResolveRealPathSafe(cur.dir)
			if err != nil || visitedDirs[curReal] {
				continue
			}
			visitedDirs[curReal] = true

			skillFilePath := filepath.Join(curReal, "SKILL.md")
			if st, err := os.Stat(skillFilePath); err == nil && !st.IsDir() && st.Size() <= maxSkillReadBytes {
				if data, err := os.ReadFile(skillFilePath); err == nil && !looksBinary(data) {
					name, desc := parseSkillMarkdown(string(data), filepath.Base(cur.dir))
					key := strings.ToLower(name)
					if name != "" && !seenSkillNames[key] {
						seenSkillNames[key] = true
						skills = append(skills, scannedSkill{
							Name:        name,
							Description: desc,
							Source:      spec.source,
							RootPath:    realRoot,
							SkillDir:    curReal,
							SkillFile:   skillFilePath,
						})
					}
				}
				continue
			}

			if cur.depth >= maxSkillDepth {
				continue
			}

			entries, err := os.ReadDir(curReal)
			if err != nil {
				continue
			}
			var subdirs []frame
			for _, ent := range entries {
				entName := ent.Name()
				if ignoredDirs[entName] || entName == "build" || entName == "vendor" {
					continue
				}
				fullChild := filepath.Join(curReal, entName)
				childInfo, err := os.Stat(fullChild)
				if err != nil || !childInfo.IsDir() {
					continue
				}
				subdirs = append(subdirs, frame{dir: fullChild, depth: cur.depth + 1})
			}
			for i := len(subdirs) - 1; i >= 0; i-- {
				stack = append(stack, subdirs[i])
			}
		}
	}

	sort.SliceStable(skills, func(i, j int) bool {
		return strings.ToLower(skills[i].Name) < strings.ToLower(skills[j].Name)
	})

	if scannedRoots == nil {
		scannedRoots = []string{}
	}
	if skills == nil {
		skills = []scannedSkill{}
	}

	return map[string]any{
		"skills":       skills,
		"scannedRoots": scannedRoots,
	}
}

func ReadSkillFile(name string, skillDir string, relFile string) (map[string]any, error) {
	if strings.TrimSpace(skillDir) == "" {
		return nil, errors.New("missing skillDir")
	}
	realSkillDir, err := security.ResolveRealPathSafe(skillDir)
	if err != nil {
		return nil, err
	}
	targetRel := strings.TrimSpace(relFile)
	if targetRel == "" {
		targetRel = "SKILL.md"
	}
	if filepath.IsAbs(targetRel) {
		return nil, fmt.Errorf("Access denied: skill file path '%s' must be relative to the skill directory", targetRel)
	}
	candidate := filepath.Join(realSkillDir, targetRel)
	realTarget, err := security.ResolveRealPathSafe(candidate)
	if err != nil {
		return nil, err
	}
	if !security.IsInsideRoot(realTarget, realSkillDir) {
		return nil, fmt.Errorf("Access denied: '%s' escapes skill directory boundary", targetRel)
	}
	st, err := os.Stat(realTarget)
	if err != nil {
		return nil, err
	}
	if st.IsDir() {
		return nil, fmt.Errorf("Path '%s' is a directory", targetRel)
	}
	if st.Size() > maxSkillReadBytes {
		return nil, fmt.Errorf("Skill file is too large (%d bytes; max %d bytes)", st.Size(), maxSkillReadBytes)
	}
	data, err := os.ReadFile(realTarget)
	if err != nil {
		return nil, err
	}
	if looksBinary(data) {
		return nil, fmt.Errorf("Skill file '%s' appears to be binary", targetRel)
	}
	relClean, err := filepath.Rel(realSkillDir, realTarget)
	if err != nil {
		relClean = targetRel
	}
	return map[string]any{
		"name":      name,
		"file":      filepath.ToSlash(relClean),
		"path":      realTarget,
		"content":   string(data),
		"sizeBytes": len(data),
	}, nil
}
