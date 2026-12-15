package diff

import (
	"strings"

	"github.com/gemini-mcp/client-go/internal/protocol"
	"github.com/pmezard/go-difflib/difflib"
)

const maxSnapshotBytes = 256 * 1024

func BuildDiffPayload(
	filePath string,
	oldContent string,
	newContent string,
	operation string,
	workspace *protocol.Workspace,
	summary string,
) *protocol.DiffPayload {
	ud := difflib.UnifiedDiff{
		A:        difflib.SplitLines(oldContent),
		B:        difflib.SplitLines(newContent),
		FromFile: "a/" + filePath,
		ToFile:   "b/" + filePath,
		Context:  3,
	}
	patch, err := difflib.GetUnifiedDiffString(ud)
	if err != nil {
		patch = ""
	}

	additions := 0
	deletions := 0
	for _, line := range strings.Split(patch, "\n") {
		if strings.HasPrefix(line, "+") && !strings.HasPrefix(line, "+++") {
			additions++
		} else if strings.HasPrefix(line, "-") && !strings.HasPrefix(line, "---") {
			deletions++
		}
	}

	var wsID *string
	var wsName *string
	if workspace != nil {
		id := workspace.ID
		name := workspace.Name
		wsID = &id
		wsName = &name
	}

	existedBefore := operation != "create"
	var beforeContent *string
	if existedBefore && len(oldContent) <= maxSnapshotBytes {
		bc := oldContent
		beforeContent = &bc
	}

	return &protocol.DiffPayload{
		WorkspaceID:   wsID,
		WorkspaceName: wsName,
		FilePath:      filePath,
		Operation:     operation,
		DiffText:      patch,
		Additions:     additions,
		Deletions:     deletions,
		Summary:       summary,
		BeforeContent: beforeContent,
		ExistedBefore: existedBefore,
	}
}
