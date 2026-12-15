package security

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/gemini-mcp/client-go/internal/protocol"
)

type ResolvedPath struct {
	ResolvedPath string
	Workspace    protocol.Workspace
	RelativePath string
}

// ResolveRealPathSafe resolves symlinks on the nearest existing ancestor
// and re-attaches non-existent trailing path segments.
func ResolveRealPathSafe(targetPath string) (string, error) {
	abs, err := filepath.Abs(targetPath)
	if err != nil {
		return "", err
	}
	var missing []string
	cursor := abs

	for {
		if _, err := os.Lstat(cursor); err == nil {
			break
		}
		parent := filepath.Dir(cursor)
		if parent == cursor {
			break
		}
		missing = append([]string{filepath.Base(cursor)}, missing...)
		cursor = parent
	}

	realBase := cursor
	if _, err := os.Lstat(cursor); err == nil {
		if resolved, err := filepath.EvalSymlinks(cursor); err == nil {
			realBase = resolved
		}
	}

	parts := append([]string{realBase}, missing...)
	return filepath.Join(parts...), nil
}

func IsInsideRoot(candidate, root string) bool {
	rel, err := filepath.Rel(root, candidate)
	if err != nil {
		return false
	}
	if rel == "." || rel == "" {
		return true
	}
	return !strings.HasPrefix(rel, "..") && !filepath.IsAbs(rel)
}

func ResolveSafePath(inputPath, workspaceArg string, workspaces []protocol.Workspace) (*ResolvedPath, error) {
	var enabled []protocol.Workspace
	for _, ws := range workspaces {
		if ws.Enabled {
			enabled = append(enabled, ws)
		}
	}
	if len(enabled) == 0 {
		return nil, errors.New("No enabled workspaces are registered. Add and enable a workspace in the WebUI.")
	}

	var matchedWs *protocol.Workspace
	if needle := strings.TrimSpace(workspaceArg); needle != "" {
		for i := range enabled {
			ws := &enabled[i]
			if ws.ID == needle || ws.Name == needle || ws.Path == needle {
				matchedWs = ws
				break
			}
		}
		if matchedWs == nil {
			return nil, fmt.Errorf("Enabled workspace '%s' not found.", needle)
		}
	}

	rawPath := strings.TrimSpace(inputPath)
	if rawPath == "" {
		var base *protocol.Workspace
		if matchedWs != nil {
			base = matchedWs
		} else if len(enabled) == 1 {
			base = &enabled[0]
		} else {
			return nil, errors.New("Missing 'path' argument.")
		}
		realRoot, err := ResolveRealPathSafe(base.Path)
		if err != nil {
			return nil, err
		}
		return &ResolvedPath{ResolvedPath: realRoot, Workspace: *base, RelativePath: "."}, nil
	}

	var candidateAbs string
	if filepath.IsAbs(rawPath) {
		candidateAbs = rawPath
	} else {
		var base *protocol.Workspace
		if matchedWs != nil {
			base = matchedWs
		} else if len(enabled) == 1 {
			base = &enabled[0]
		} else {
			return nil, errors.New("Relative path requires 'workspace' argument when multiple workspaces are enabled.")
		}
		candidateAbs = filepath.Join(base.Path, rawPath)
	}

	realCandidate, err := ResolveRealPathSafe(candidateAbs)
	if err != nil {
		return nil, err
	}

	candidates := enabled
	if matchedWs != nil {
		candidates = []protocol.Workspace{*matchedWs}
	}

	for _, ws := range candidates {
		realRoot, err := ResolveRealPathSafe(ws.Path)
		if err != nil {
			continue
		}
		if IsInsideRoot(realCandidate, realRoot) {
			rel, err := filepath.Rel(realRoot, realCandidate)
			if err != nil || rel == "" {
				rel = "."
			}
			return &ResolvedPath{
				ResolvedPath: realCandidate,
				Workspace:    ws,
				RelativePath: filepath.ToSlash(rel),
			}, nil
		}
	}

	return nil, fmt.Errorf("Access denied: '%s' resolves outside enabled workspace boundaries.", rawPath)
}
