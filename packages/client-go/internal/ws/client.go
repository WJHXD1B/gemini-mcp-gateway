package ws

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/gemini-mcp/client-go/internal/config"
	"github.com/gemini-mcp/client-go/internal/protocol"
	"github.com/gemini-mcp/client-go/internal/tools"
	"github.com/gorilla/websocket"
)

type Options struct {
	URL                  string
	Token                string
	DeviceID             string
	Name                 string
	ConfigPath           string
	SaveConnectionFields bool
	ProxyURL             string
	SkillsConfig         *protocol.SkillsConfigHint
}

type Client struct {
	opts    Options
	writeMu sync.Mutex
}

func NewClient(opts Options) *Client {
	return &Client{opts: opts}
}

func (c *Client) buildWSURL() (string, error) {
	raw := strings.TrimRight(strings.TrimSpace(c.opts.URL), "/")
	switch {
	case strings.HasPrefix(raw, "https://"):
		raw = "wss://" + strings.TrimPrefix(raw, "https://")
	case strings.HasPrefix(raw, "http://"):
		raw = "ws://" + strings.TrimPrefix(raw, "http://")
	case !strings.HasPrefix(raw, "ws://") && !strings.HasPrefix(raw, "wss://"):
		raw = "wss://" + raw
	}
	if !strings.HasSuffix(raw, "/ws/client") {
		raw += "/ws/client"
	}
	u, err := url.Parse(raw)
	if err != nil {
		return "", err
	}
	q := u.Query()
	q.Set("deviceId", c.opts.DeviceID)
	q.Set("name", c.opts.Name)
	u.RawQuery = q.Encode()
	return u.String(), nil
}

func (c *Client) writeText(conn *websocket.Conn, msg []byte) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	_ = conn.SetWriteDeadline(time.Now().Add(15 * time.Second))
	return conn.WriteMessage(websocket.TextMessage, msg)
}

func (c *Client) writeJSON(conn *websocket.Conn, payload any) error {
	data, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	return c.writeText(conn, data)
}

func (c *Client) persistAssigned(assigned protocol.DeviceAssignedPayload) {
	existing, _ := config.LoadConfig(c.opts.ConfigPath)
	serverURL := existing.ServerURL
	if c.opts.SaveConnectionFields || serverURL == "" {
		serverURL = c.opts.URL
	}
	clientToken := existing.ClientToken
	if c.opts.SaveConnectionFields || clientToken == "" {
		clientToken = c.opts.Token
	}

	next := config.ClientConfig{
		ServerURL:          serverURL,
		ClientToken:        clientToken,
		DeviceID:           assigned.DeviceID,
		DeviceName:         assigned.DeviceName,
		McpURL:             assigned.McpURL,
		GatewayToken:       assigned.GatewayToken,
		GatewayHeaderName:  assigned.GatewayHeaderName,
		ProxyURL:           existing.ProxyURL,
		EnableSkills:       existing.EnableSkills,
		AutoDiscoverSkills: existing.AutoDiscoverSkills,
		SkillsDirs:         existing.SkillsDirs,
		UpdatedAt:          time.Now().UTC().Format(time.RFC3339),
	}
	if c.opts.SaveConnectionFields && c.opts.ProxyURL != "" {
		next.ProxyURL = c.opts.ProxyURL
	}
	if err := config.SaveConfig(c.opts.ConfigPath, next); err != nil {
		fmt.Fprintf(os.Stderr, "[gemini-mcp] Warning: failed to persist config: %v\n", err)
	}
}

func (c *Client) Run(ctx context.Context) {
	defer tools.KillAllBackgroundJobs()
	backoff := 1 * time.Second
	const heartbeatReadTimeout = 75 * time.Second

	for {
		if ctx.Err() != nil {
			return
		}

		wsURL, err := c.buildWSURL()
		if err != nil {
			fmt.Fprintf(os.Stderr, "[gemini-mcp] Invalid server URL: %v\n", err)
			return
		}

		proxyFn, err := buildProxyFunc(c.opts.ProxyURL)
		if err != nil {
			fmt.Fprintf(os.Stderr, "[gemini-mcp] Invalid proxy configuration: %v\n", err)
			return
		}

		proxyNote := ""
		if probeReq, probeErr := http.NewRequest(http.MethodGet, wsURL, nil); probeErr == nil {
			if pURL, pErr := proxyFn(probeReq); pErr != nil {
				fmt.Fprintf(os.Stderr, "[gemini-mcp] Proxy resolution error: %v\n", pErr)
			} else if pURL != nil {
				proxyNote = fmt.Sprintf(", proxy=%s", formatProxyForLog(pURL))
			}
		}

		fmt.Printf("[gemini-mcp] Connecting to %s (deviceId=%s, name=%q%s)...\n", wsURL, c.opts.DeviceID, c.opts.Name, proxyNote)
		headers := http.Header{}
		headers.Set("X-Client-Token", c.opts.Token)
		headers.Set("X-Device-Id", c.opts.DeviceID)

		dialer := websocket.Dialer{
			HandshakeTimeout: 15 * time.Second,
			Proxy:            proxyFn,
		}
		conn, resp, err := dialer.DialContext(ctx, wsURL, headers)
		if err != nil {
			if resp != nil {
				fmt.Fprintf(os.Stderr, "[gemini-mcp] Connect failed (HTTP %d): %v\n", resp.StatusCode, err)
			} else {
				fmt.Fprintf(os.Stderr, "[gemini-mcp] Connect failed: %v\n", err)
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(backoff):
			}
			backoff = min(30*time.Second, time.Duration(float64(backoff)*1.6))
			continue
		}

		backoff = 1 * time.Second
		fmt.Println("[gemini-mcp] WebSocket connected. Performing handshake...")

		hostname, _ := os.Hostname()
		hello := protocol.ClientHelloPayload{
			Type:          "client_hello",
			DeviceID:      c.opts.DeviceID,
			Name:          c.opts.Name,
			Hostname:      hostname,
			Platform:      runtime.GOOS,
			Arch:          runtime.GOARCH,
			NodeVersion:   runtime.Version(),
			ClientVersion: protocol.ClientVersion,
			PID:           os.Getpid(),
			SkillsConfig:  c.opts.SkillsConfig,
		}
		if err := c.writeJSON(conn, hello); err != nil {
			_ = conn.Close()
			continue
		}

		sessionCtx, cancelSession := context.WithCancel(ctx)
		go func() {
			ticker := time.NewTicker(30 * time.Second)
			defer ticker.Stop()
			for {
				select {
				case <-sessionCtx.Done():
					return
				case <-ticker.C:
					if err := c.writeText(conn, []byte("ping")); err != nil {
						return
					}
				}
			}
		}()

		go func() {
			<-sessionCtx.Done()
			_ = conn.WriteControl(
				websocket.CloseMessage,
				websocket.FormatCloseMessage(websocket.CloseNormalClosure, "Client shutdown"),
				time.Now().Add(2*time.Second),
			)
			_ = conn.Close()
		}()

		for {
			_ = conn.SetReadDeadline(time.Now().Add(heartbeatReadTimeout))
			_, msgBytes, err := conn.ReadMessage()
			if err != nil {
				if ctx.Err() == nil {
					var netErr net.Error
					if errors.As(err, &netErr) && netErr.Timeout() {
						fmt.Fprintf(os.Stderr, "[gemini-mcp] Heartbeat timeout (no response in %s), reconnecting...\n", heartbeatReadTimeout)
					} else {
						fmt.Fprintf(os.Stderr, "[gemini-mcp] Disconnected: %v\n", err)
					}
				}
				break
			}

			text := string(msgBytes)
			if text == "pong" {
				continue
			}

			var envelope struct {
				Type string `json:"type"`
			}
			if err := json.Unmarshal(msgBytes, &envelope); err != nil {
				continue
			}

			switch envelope.Type {
			case "device_assigned":
				var assigned protocol.DeviceAssignedPayload
				if err := json.Unmarshal(msgBytes, &assigned); err == nil {
					c.persistAssigned(assigned)
					fmt.Println()
					fmt.Println("============================================================")
					fmt.Println("  Gemini MCP Device Registered & Credentials Synced")
					fmt.Println("============================================================")
					fmt.Printf("  Config File : %s\n", c.opts.ConfigPath)
					fmt.Printf("  Device ID   : %s\n", assigned.DeviceID)
					fmt.Printf("  Device Name : %s\n", assigned.DeviceName)
					fmt.Printf("  MCP URL     : %s\n", assigned.McpURL)
					fmt.Printf("  Gateway Pass: %s\n", assigned.GatewayToken)
					fmt.Printf("  Header Name : %s\n", assigned.GatewayHeaderName)
					fmt.Println("============================================================")
					fmt.Println()
				}

			case "tool_request":
				var req protocol.ToolRequestPayload
				if err := json.Unmarshal(msgBytes, &req); err != nil {
					continue
				}
				shortID := req.RequestID
				if len(shortID) > 8 {
					shortID = shortID[:8]
				}
				fmt.Printf("[gemini-mcp] -> %s (%s)\n", req.Tool, shortID)
				go func(r protocol.ToolRequestPayload) {
					resp := tools.HandleToolRequest(r)
					_ = c.writeJSON(conn, resp)
				}(req)
			}
		}

		cancelSession()
		_ = conn.Close()

		if ctx.Err() != nil {
			return
		}
		fmt.Printf("[gemini-mcp] Reconnecting in %s...\n", backoff)
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
		backoff = min(30*time.Second, time.Duration(float64(backoff)*1.6))
	}
}
