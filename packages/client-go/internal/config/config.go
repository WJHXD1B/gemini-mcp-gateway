package config

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

type ClientConfig struct {
	ServerURL          string   `json:"serverUrl"`
	ClientToken        string   `json:"clientToken"`
	DeviceID           string   `json:"deviceId"`
	DeviceName         string   `json:"deviceName"`
	McpURL             string   `json:"mcpUrl,omitempty"`
	GatewayToken       string   `json:"gatewayToken,omitempty"`
	GatewayHeaderName  string   `json:"gatewayHeaderName,omitempty"`
	ProxyURL           string   `json:"proxyUrl,omitempty"`
	EnableSkills       *bool    `json:"enableSkills,omitempty"`
	AutoDiscoverSkills *bool    `json:"autoDiscoverSkills,omitempty"`
	SkillsDirs         []string `json:"skillsDirs,omitempty"`
	UpdatedAt          string   `json:"updatedAt,omitempty"`
}

func DefaultConfigPath() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".gemini-mcp", "config.json"), nil
}

func LoadConfig(configPath string) (ClientConfig, bool) {
	var cfg ClientConfig
	data, err := os.ReadFile(configPath)
	if err != nil {
		return cfg, false
	}
	if err := json.Unmarshal(data, &cfg); err != nil {
		fmt.Fprintf(os.Stderr, "[gemini-mcp] Warning: failed to parse config at %s: %v\n", configPath, err)
		return ClientConfig{}, true
	}
	return cfg, true
}

func SaveConfig(configPath string, cfg ClientConfig) error {
	dir := filepath.Dir(configPath)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	if err := os.WriteFile(configPath, data, 0o600); err != nil {
		return err
	}
	_ = os.Chmod(configPath, 0o600)
	return nil
}

func GenerateDeviceID() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return "dev_" + hex.EncodeToString(b)
}
