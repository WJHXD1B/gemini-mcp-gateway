package ws

import (
	"bufio"
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func clearProxyEnv(t *testing.T) {
	t.Helper()
	for _, k := range []string{
		"HTTP_PROXY", "http_proxy",
		"HTTPS_PROXY", "https_proxy",
		"ALL_PROXY", "all_proxy",
		"NO_PROXY", "no_proxy",
	} {
		t.Setenv(k, "")
	}
}

func TestHTTPConnectProxyTunnelWebSocket(t *testing.T) {
	clearProxyEnv(t)

	upgrader := websocket.Upgrader{CheckOrigin: func(r *http.Request) bool { return true }}
	wsServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		_, msg, err := conn.ReadMessage()
		if err == nil {
			_ = conn.WriteMessage(websocket.TextMessage, msg)
		}
	}))
	defer wsServer.Close()

	var connectCount atomic.Int32
	var seenTarget atomic.Value

	proxyLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("failed to listen proxy: %v", err)
	}
	defer proxyLn.Close()

	expectedTarget := "remote-gateway.example:" + strings.Split(wsServer.Listener.Addr().String(), ":")[1]

	go func() {
		for {
			clientConn, err := proxyLn.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				br := bufio.NewReader(c)
				req, err := http.ReadRequest(br)
				if err != nil {
					return
				}
				if req.Method != http.MethodConnect {
					_, _ = io.WriteString(c, "HTTP/1.1 405 Method Not Allowed\r\n\r\n")
					return
				}
				connectCount.Add(1)
				seenTarget.Store(req.Host)
				dialTarget := req.Host
				if dialTarget == expectedTarget {
					dialTarget = wsServer.Listener.Addr().String()
				}
				upstream, err := net.DialTimeout("tcp", dialTarget, 3*time.Second)
				if err != nil {
					_, _ = io.WriteString(c, "HTTP/1.1 502 Bad Gateway\r\n\r\n")
					return
				}
				defer upstream.Close()
				_, _ = io.WriteString(c, "HTTP/1.1 200 Connection established\r\n\r\n")

				done := make(chan struct{}, 2)
				go func() {
					_, _ = io.Copy(upstream, br)
					done <- struct{}{}
				}()
				go func() {
					_, _ = io.Copy(c, upstream)
					done <- struct{}{}
				}()
				<-done
			}(clientConn)
		}
	}()

	proxyAddr := proxyLn.Addr().String()
	t.Setenv("HTTP_PROXY", "http://"+proxyAddr)

	proxyFn, err := buildProxyFunc("")
	if err != nil {
		t.Fatalf("buildProxyFunc failed: %v", err)
	}

	wsURL := "ws://" + expectedTarget + "/ws/client"
	dialer := websocket.Dialer{
		HandshakeTimeout: 5 * time.Second,
		Proxy:            proxyFn,
	}
	conn, _, err := dialer.DialContext(context.Background(), wsURL, nil)
	if err != nil {
		t.Fatalf("WebSocket dial through HTTP CONNECT proxy failed: %v", err)
	}
	defer conn.Close()

	if err := conn.WriteMessage(websocket.TextMessage, []byte("ping-via-proxy")); err != nil {
		t.Fatalf("write failed: %v", err)
	}
	_, echo, err := conn.ReadMessage()
	if err != nil {
		t.Fatalf("read failed: %v", err)
	}
	if string(echo) != "ping-via-proxy" {
		t.Fatalf("unexpected echo %q", string(echo))
	}
	if connectCount.Load() != 1 {
		t.Fatalf("expected proxy CONNECT count 1, got %d", connectCount.Load())
	}
	if gotTarget, _ := seenTarget.Load().(string); gotTarget != expectedTarget {
		t.Fatalf("expected proxy CONNECT target %q, got %q", expectedTarget, gotTarget)
	}
}

func TestDeadProxyFailsInsteadOfDirectFallback(t *testing.T) {
	clearProxyEnv(t)

	deadLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("failed to allocate dead port: %v", err)
	}
	deadAddr := deadLn.Addr().String()
	_ = deadLn.Close()

	t.Setenv("HTTPS_PROXY", "http://"+deadAddr)
	proxyFn, err := buildProxyFunc("")
	if err != nil {
		t.Fatalf("buildProxyFunc failed: %v", err)
	}

	dialer := websocket.Dialer{
		HandshakeTimeout: 3 * time.Second,
		Proxy:            proxyFn,
	}
	conn, _, err := dialer.DialContext(context.Background(), "wss://remote-gateway.example/ws/client", nil)
	if err == nil {
		_ = conn.Close()
		t.Fatalf("expected dial via dead proxy %s to fail", deadAddr)
	}
	if !strings.Contains(err.Error(), deadAddr) {
		t.Fatalf("expected dial error to reference dead proxy %s, got: %v", deadAddr, err)
	}
}

func TestProxyResolutionModesAndNoProxy(t *testing.T) {
	clearProxyEnv(t)

	t.Setenv("ALL_PROXY", "socks5h://127.0.0.1:1080")
	t.Setenv("NO_PROXY", "*.local,localhost,10.0.0.0/8")

	proxyFn, err := buildProxyFunc("")
	if err != nil {
		t.Fatalf("buildProxyFunc failed: %v", err)
	}

	wssReq, _ := http.NewRequest(http.MethodGet, "wss://gateway.example.com/ws/client", nil)
	resolved, err := proxyFn(wssReq)
	if err != nil || resolved == nil || resolved.Scheme != "socks5" || resolved.Host != "127.0.0.1:1080" {
		t.Fatalf("expected socks5://127.0.0.1:1080 from ALL_PROXY socks5h, got %v (err=%v)", resolved, err)
	}

	localReq, _ := http.NewRequest(http.MethodGet, "wss://dev.local/ws/client", nil)
	if bypassed, err := proxyFn(localReq); err != nil || bypassed != nil {
		t.Fatalf("expected NO_PROXY wildcard *.local bypass, got %v (err=%v)", bypassed, err)
	}

	cidrReq, _ := http.NewRequest(http.MethodGet, "wss://10.1.2.3/ws/client", nil)
	if bypassed, err := proxyFn(cidrReq); err != nil || bypassed != nil {
		t.Fatalf("expected NO_PROXY CIDR 10.0.0.0/8 bypass, got %v (err=%v)", bypassed, err)
	}

	directFn, err := buildProxyFunc("direct")
	if err != nil {
		t.Fatalf("buildProxyFunc(direct) failed: %v", err)
	}
	if got, err := directFn(wssReq); err != nil || got != nil {
		t.Fatalf("expected direct override to ignore env proxy, got %v (err=%v)", got, err)
	}

	explicitFn, err := buildProxyFunc("127.0.0.1:7890")
	if err != nil {
		t.Fatalf("buildProxyFunc(127.0.0.1:7890) failed: %v", err)
	}
	if got, err := explicitFn(wssReq); err != nil || got == nil || got.String() != "http://127.0.0.1:7890" {
		t.Fatalf("expected http://127.0.0.1:7890, got %v (err=%v)", got, err)
	}
}

func TestParseWindowsProxyServerAndBypass(t *testing.T) {
	if got := parseWindowsProxyServer("127.0.0.1:7890", "https"); got != "127.0.0.1:7890" {
		t.Fatalf("unexpected single server parse: %q", got)
	}
	mapped := "http=127.0.0.1:7890;https=127.0.0.1:7891;socks=127.0.0.1:7892"
	if got := parseWindowsProxyServer(mapped, "wss"); got != "127.0.0.1:7891" {
		t.Fatalf("expected https entry for wss, got %q", got)
	}
	if got := parseWindowsProxyServer(mapped, "ws"); got != "127.0.0.1:7890" {
		t.Fatalf("expected http entry for ws, got %q", got)
	}
	if got := parseWindowsProxyServer("socks=127.0.0.1:7892", "wss"); got != "socks5://127.0.0.1:7892" {
		t.Fatalf("expected socks5:// prefix for socks entry, got %q", got)
	}
	if !isBypassedByNoProxy("intranet", "<local>") {
		t.Fatal("expected <local> to match non-dotted hostname")
	}
	if !isBypassedByNoProxy("127.0.0.1", "127.*;*.corp.internal") {
		t.Fatal("expected 127.* override to match 127.0.0.1")
	}
	if isBypassedByNoProxy("gemini-mcp.workers.dev", "<local>;127.*;*.corp.internal") {
		t.Fatal("did not expect public host to match local override")
	}
}

func TestFormatProxyForLogMasksPassword(t *testing.T) {
	u, _ := url.Parse("http://alice:supersecret@127.0.0.1:7890")
	masked := formatProxyForLog(u)
	if strings.Contains(masked, "supersecret") || !strings.Contains(masked, "alice:") {
		t.Fatalf("expected masked password in %q", masked)
	}
}
