package main

import (
	"bufio"
	"context"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/gemini-mcp/client-go/internal/config"
	"github.com/gemini-mcp/client-go/internal/protocol"
	"github.com/gemini-mcp/client-go/internal/ws"
)

func parseArgs(argv []string) (string, map[string]string, map[string]bool) {
	command := ""
	values := make(map[string]string)
	bools := make(map[string]bool)

	for i := 0; i < len(argv); i++ {
		arg := argv[i]
		if arg == "--help" || arg == "-h" {
			bools["help"] = true
		} else if strings.HasPrefix(arg, "--") {
			key := strings.TrimPrefix(arg, "--")
			if strings.Contains(key, "=") {
				parts := strings.SplitN(key, "=", 2)
				values[parts[0]] = parts[1]
			} else if i+1 < len(argv) && !strings.HasPrefix(argv[i+1], "--") {
				values[key] = argv[i+1]
				i++
			} else {
				bools[key] = true
			}
		} else if command == "" {
			command = arg
		}
	}
	return command, values, bools
}

func printHelp() {
	fmt.Print(`gemini-mcp - Lightweight Go relay agent for Gemini Remote MCP

Usage:
  gemini-mcp [init] [options]

Commands:
  (default)   Connect to the Gateway server (prompts interactively on first run if unconfigured)
  init        Write/update the local config file and exit without connecting

Options:
  --config <path>     Path to config JSON (default: ~/.gemini-mcp/config.json)
  --url <url>         Server URL (or env GEMINI_MCP_URL)
  --token <token>     Client registration token (or env GEMINI_MCP_CLIENT_TOKEN)
  --device-id <id>    Explicit unique device ID (auto-generated & saved if omitted)
  --name <label>      Display name for this device (defaults to hostname)
  --proxy <url>       Proxy URL (http://, https://, socks5://, socks5h://, or 'direct'; env GEMINI_MCP_PROXY / HTTPS_PROXY / ALL_PROXY / Windows system proxy)
  --skills            Enable read-only local Agent Skills discovery (~/.agents/skills, etc.)
  --skills-dir <dirs> Comma-separated custom Agent Skills root directories (implies --skills)
  --save              Persist CLI --url / --token / --name / --proxy / --skills overrides into config file
  --help              Show this help message
`)
}

func isInteractiveTTY() bool {
	inInfo, err1 := os.Stdin.Stat()
	outInfo, err2 := os.Stdout.Stat()
	if err1 != nil || err2 != nil {
		return false
	}
	return (inInfo.Mode()&os.ModeCharDevice) != 0 && (outInfo.Mode()&os.ModeCharDevice) != 0
}

func normalizeServerURL(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	if !strings.Contains(trimmed, "://") {
		trimmed = "https://" + trimmed
	}
	return strings.TrimRight(trimmed, "/")
}

func promptLine(reader *bufio.Reader, label string, required bool, defaultVal string) (string, bool) {
	for {
		fmt.Printf("\n%s\n> ", label)
		line, err := reader.ReadString('\n')
		val := strings.TrimSpace(strings.ReplaceAll(line, "\r", ""))
		if val == "" && defaultVal != "" {
			return defaultVal, true
		}
		if val != "" {
			return val, true
		}
		if err != nil {
			return "", false
		}
		if !required {
			return "", true
		}
		fmt.Println("  Value cannot be empty. Please try again (Ctrl+C to cancel).")
	}
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func main() {
	command, values, bools := parseArgs(os.Args[1:])
	if bools["help"] {
		printHelp()
		return
	}

	defaultCfg, err := config.DefaultConfigPath()
	if err != nil {
		fmt.Fprintf(os.Stderr, "[gemini-mcp] Failed to resolve home dir: %v\n", err)
		os.Exit(1)
	}

	configPath, err := filepath.Abs(firstNonEmpty(values["config"], os.Getenv("GEMINI_MCP_CONFIG"), defaultCfg))
	if err != nil {
		fmt.Fprintf(os.Stderr, "[gemini-mcp] Invalid config path: %v\n", err)
		os.Exit(1)
	}

	fileConfig, fileExists := config.LoadConfig(configPath)
	hostname, _ := os.Hostname()
	if hostname == "" {
		hostname = "workstation"
	}

	serverURL := firstNonEmpty(values["url"], os.Getenv("GEMINI_MCP_URL"), fileConfig.ServerURL)
	clientToken := firstNonEmpty(values["token"], os.Getenv("GEMINI_MCP_CLIENT_TOKEN"), fileConfig.ClientToken)
	deviceID := firstNonEmpty(values["device-id"], os.Getenv("GEMINI_MCP_DEVICE_ID"), fileConfig.DeviceID)
	if deviceID == "" {
		deviceID = config.GenerateDeviceID()
	}
	deviceName := firstNonEmpty(values["name"], os.Getenv("GEMINI_MCP_CLIENT_NAME"), fileConfig.DeviceName, hostname)
	proxyURL := firstNonEmpty(values["proxy"], os.Getenv("GEMINI_MCP_PROXY"), fileConfig.ProxyURL)

	prompted := false
	if (serverURL == "" || clientToken == "") && isInteractiveTTY() {
		reader := bufio.NewReader(os.Stdin)
		fmt.Println("\nFirst-time setup for Gemini MCP Client")
		if serverURL == "" {
			val, ok := promptLine(reader, "[1/3] Server URL (e.g. https://your-gateway.example.com)", true, "")
			if !ok {
				fmt.Fprintln(os.Stderr, "\nSetup cancelled.")
				os.Exit(1)
			}
			serverURL = val
		}
		if clientToken == "" {
			val, ok := promptLine(reader, "[2/3] Client Token (from WebUI Settings)", true, "")
			if !ok {
				fmt.Fprintln(os.Stderr, "\nSetup cancelled.")
				os.Exit(1)
			}
			clientToken = val
		}
		val, ok := promptLine(reader, fmt.Sprintf("[3/3] Device Name [default: %s]", deviceName), false, deviceName)
		if !ok {
			fmt.Fprintln(os.Stderr, "\nSetup cancelled.")
			os.Exit(1)
		}
		deviceName = val
		fmt.Println()
		prompted = true
	}

	serverURL = normalizeServerURL(serverURL)

	shouldSave := command == "init" || bools["save"] || !fileExists || prompted

	var skillsDirs []string
	if rawDirs := strings.TrimSpace(values["skills-dir"]); rawDirs != "" {
		for _, part := range strings.Split(rawDirs, ",") {
			if trimmed := strings.TrimSpace(part); trimmed != "" {
				skillsDirs = append(skillsDirs, trimmed)
			}
		}
	} else if len(fileConfig.SkillsDirs) > 0 {
		skillsDirs = append(skillsDirs, fileConfig.SkillsDirs...)
	}

	var skillsConfigHint *protocol.SkillsConfigHint
	if bools["skills"] || len(skillsDirs) > 0 || fileConfig.EnableSkills != nil || fileConfig.AutoDiscoverSkills != nil {
		enabledVal := bools["skills"] || len(values["skills-dir"]) > 0
		if !enabledVal && fileConfig.EnableSkills != nil {
			enabledVal = *fileConfig.EnableSkills
		}
		autoDiscoverVal := true
		if fileConfig.AutoDiscoverSkills != nil {
			autoDiscoverVal = *fileConfig.AutoDiscoverSkills
		}
		skillsConfigHint = &protocol.SkillsConfigHint{
			Enabled:      &enabledVal,
			AutoDiscover: &autoDiscoverVal,
			CustomPaths:  skillsDirs,
		}
	}

	if serverURL == "" || clientToken == "" {
		fmt.Fprintf(os.Stderr, "Error: Missing serverUrl or clientToken.\nPass --url and --token, or configure them in %s.\n\n", configPath)
		printHelp()
		os.Exit(1)
	}

	if shouldSave {
		nextCfg := fileConfig
		nextCfg.ServerURL = serverURL
		nextCfg.ClientToken = clientToken
		nextCfg.DeviceID = deviceID
		nextCfg.DeviceName = deviceName
		if proxyURL != "" {
			nextCfg.ProxyURL = proxyURL
		}
		if skillsConfigHint != nil {
			nextCfg.EnableSkills = skillsConfigHint.Enabled
			nextCfg.AutoDiscoverSkills = skillsConfigHint.AutoDiscover
			nextCfg.SkillsDirs = skillsConfigHint.CustomPaths
		}
		nextCfg.UpdatedAt = time.Now().UTC().Format(time.RFC3339)
		if err := config.SaveConfig(configPath, nextCfg); err != nil {
			fmt.Fprintf(os.Stderr, "[gemini-mcp] Failed to save config: %v\n", err)
			os.Exit(1)
		}
		fmt.Printf("[gemini-mcp] Saved configuration to %s\n", configPath)
	}

	if command == "init" {
		fmt.Printf("[gemini-mcp] Initialized deviceId=%s. Run without 'init' to connect.\n", deviceID)
		return
	}

	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()

	client := ws.NewClient(ws.Options{
		URL:                  serverURL,
		Token:                clientToken,
		DeviceID:             deviceID,
		Name:                 deviceName,
		ConfigPath:           configPath,
		SaveConnectionFields: shouldSave,
		ProxyURL:             proxyURL,
		SkillsConfig:         skillsConfigHint,
	})
	client.Run(ctx)
	fmt.Println("\n[gemini-mcp] Shutdown complete.")
}
