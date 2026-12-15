package protocol

type Workspace struct {
	ID             string  `json:"id"`
	Name           string  `json:"name"`
	Path           string  `json:"path"`
	Description    string  `json:"description"`
	Enabled        bool    `json:"enabled"`
	CreatedAt      int64   `json:"createdAt"`
	LastVerifiedAt *int64  `json:"lastVerifiedAt"`
	ExistsOnClient *bool   `json:"existsOnClient"`
	GitBranch      *string `json:"gitBranch"`
}

type DiffPayload struct {
	WorkspaceID   *string `json:"workspaceId"`
	WorkspaceName *string `json:"workspaceName"`
	FilePath      string  `json:"filePath"`
	Operation     string  `json:"operation"`
	DiffText      string  `json:"diffText"`
	Additions     int     `json:"additions"`
	Deletions     int     `json:"deletions"`
	Summary       string  `json:"summary"`
	BeforeContent *string `json:"beforeContent,omitempty"`
	ExistedBefore bool    `json:"existedBefore"`
}

type CommandResultPayload struct {
	ExitCode   int    `json:"exitCode"`
	Stdout     string `json:"stdout"`
	Stderr     string `json:"stderr"`
	DurationMs int64  `json:"durationMs"`
	Cwd        string `json:"cwd"`
}

type SkillsConfigHint struct {
	Enabled      *bool    `json:"enabled,omitempty"`
	AutoDiscover *bool    `json:"autoDiscover,omitempty"`
	CustomPaths  []string `json:"customPaths,omitempty"`
}

// ClientVersion can be overridden via -ldflags at build time.
var ClientVersion = "v0.1.8"

type ClientHelloPayload struct {
	Type          string            `json:"type"`
	DeviceID      string            `json:"deviceId"`
	Name          string            `json:"name"`
	Hostname      string            `json:"hostname"`
	Platform      string            `json:"platform"`
	Arch          string            `json:"arch"`
	NodeVersion   string            `json:"nodeVersion"`
	ClientVersion string            `json:"clientVersion,omitempty"`
	PID           int               `json:"pid"`
	SkillsConfig  *SkillsConfigHint `json:"skillsConfig,omitempty"`
}

type DeviceAssignedPayload struct {
	Type              string `json:"type"`
	DeviceID          string `json:"deviceId"`
	DeviceName        string `json:"deviceName"`
	McpURL            string `json:"mcpUrl"`
	GatewayToken      string `json:"gatewayToken"`
	GatewayHeaderName string `json:"gatewayHeaderName"`
}

type ToolRequestPayload struct {
	Type             string         `json:"type"`
	RequestID        string         `json:"requestId"`
	Tool             string         `json:"tool"`
	Args             map[string]any `json:"args"`
	Workspaces       []Workspace    `json:"workspaces"`
	CommandTimeoutMs int            `json:"commandTimeoutMs"`
}

type ToolResponsePayload struct {
	Type          string                `json:"type"`
	RequestID     string                `json:"requestId"`
	OK            bool                  `json:"ok"`
	Result        any                   `json:"result,omitempty"`
	Error         string                `json:"error,omitempty"`
	Diff          *DiffPayload          `json:"diff,omitempty"`
	CommandResult *CommandResultPayload `json:"commandResult,omitempty"`
}
