package ws

import (
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
)

func firstEnv(keys ...string) string {
	for _, k := range keys {
		if v := strings.TrimSpace(os.Getenv(k)); v != "" {
			return v
		}
	}
	return ""
}

func cloneReqForHTTPProxy(req *http.Request) *http.Request {
	if req == nil || req.URL == nil {
		return req
	}
	scheme := strings.ToLower(req.URL.Scheme)
	if scheme != "ws" && scheme != "wss" {
		return req
	}
	cloned := req.Clone(req.Context())
	uCopy := *req.URL
	if scheme == "ws" {
		uCopy.Scheme = "http"
	} else {
		uCopy.Scheme = "https"
	}
	cloned.URL = &uCopy
	return cloned
}

// normalizeProxyURL parses a user- or system-supplied proxy string.
// Values "direct" / "none" explicitly disable proxying (returning nil, nil).
func normalizeProxyURL(raw string) (*url.URL, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, nil
	}
	lower := strings.ToLower(trimmed)
	if lower == "direct" || lower == "none" {
		return nil, nil
	}
	if !strings.Contains(trimmed, "://") {
		trimmed = "http://" + trimmed
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return nil, fmt.Errorf("invalid proxy URL %q: %w", raw, err)
	}
	if u.Host == "" {
		return nil, fmt.Errorf("invalid proxy URL %q: missing host", raw)
	}
	scheme := strings.ToLower(u.Scheme)
	switch scheme {
	case "http", "https", "socks5":
		u.Scheme = scheme
	case "socks5h":
		// gorilla/websocket's bundled proxy dialer matches "socks5" and already sends domain names to the proxy
		u.Scheme = "socks5"
	case "socks":
		u.Scheme = "socks5"
	default:
		return nil, fmt.Errorf("unsupported proxy scheme %q (expected http, https, socks5, socks5h, or direct)", u.Scheme)
	}
	return u, nil
}

func normalizeParsedProxy(u *url.URL) *url.URL {
	if u == nil {
		return nil
	}
	clone := *u
	scheme := strings.ToLower(clone.Scheme)
	if scheme == "socks5h" || scheme == "socks" {
		clone.Scheme = "socks5"
	} else {
		clone.Scheme = scheme
	}
	return &clone
}

func matchWildcard(pattern, target string) bool {
	if pattern == "*" {
		return true
	}
	parts := strings.Split(pattern, "*")
	if len(parts) == 1 {
		return pattern == target
	}
	if !strings.HasPrefix(target, parts[0]) || !strings.HasSuffix(target, parts[len(parts)-1]) {
		return false
	}
	idx := len(parts[0])
	end := len(target) - len(parts[len(parts)-1])
	for i := 1; i < len(parts)-1; i++ {
		if parts[i] == "" {
			continue
		}
		found := strings.Index(target[idx:end], parts[i])
		if found < 0 {
			return false
		}
		idx += found + len(parts[i])
	}
	return true
}

func isBypassedByNoProxy(host string, noProxy string) bool {
	host = strings.ToLower(strings.TrimSpace(host))
	if host == "" || strings.TrimSpace(noProxy) == "" {
		return false
	}
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	ip := net.ParseIP(host)

	entries := strings.FieldsFunc(noProxy, func(r rune) bool {
		return r == ',' || r == ';'
	})
	for _, rawEntry := range entries {
		entry := strings.ToLower(strings.TrimSpace(rawEntry))
		if entry == "" {
			continue
		}
		if entry == "*" {
			return true
		}
		if entry == "<local>" {
			if !strings.Contains(host, ".") || host == "localhost" || (ip != nil && ip.IsLoopback()) {
				return true
			}
			continue
		}
		if ip != nil {
			if _, cidr, err := net.ParseCIDR(entry); err == nil && cidr.Contains(ip) {
				return true
			}
			if entryIP := net.ParseIP(entry); entryIP != nil && entryIP.Equal(ip) {
				return true
			}
		}
		entryHost := entry
		if h, _, err := net.SplitHostPort(entryHost); err == nil {
			entryHost = h
		}
		if strings.Contains(entryHost, "*") {
			if matchWildcard(entryHost, host) {
				return true
			}
			continue
		}
		if strings.HasPrefix(entryHost, ".") {
			if strings.HasSuffix(host, entryHost) || host == entryHost[1:] {
				return true
			}
			continue
		}
		if host == entryHost || strings.HasSuffix(host, "."+entryHost) {
			return true
		}
	}
	return false
}

// parseWindowsProxyServer parses WinINET ProxyServer strings, either a single
// host:port / URL or protocol map like "http=127.0.0.1:7890;https=127.0.0.1:7890;socks=127.0.0.1:7891".
func parseWindowsProxyServer(server string, scheme string) string {
	trimmed := strings.TrimSpace(server)
	if trimmed == "" {
		return ""
	}
	if !strings.Contains(trimmed, "=") {
		return trimmed
	}

	protoMap := make(map[string]string)
	for _, part := range strings.Split(trimmed, ";") {
		kv := strings.SplitN(strings.TrimSpace(part), "=", 2)
		if len(kv) != 2 {
			continue
		}
		k := strings.ToLower(strings.TrimSpace(kv[0]))
		v := strings.TrimSpace(kv[1])
		if k != "" && v != "" {
			protoMap[k] = v
		}
	}

	targetProto := strings.ToLower(strings.TrimSpace(scheme))
	switch targetProto {
	case "wss":
		targetProto = "https"
	case "ws":
		targetProto = "http"
	}

	if targetProto == "https" {
		if v := protoMap["https"]; v != "" {
			return v
		}
		if v := protoMap["http"]; v != "" {
			return v
		}
	} else {
		if v := protoMap["http"]; v != "" {
			return v
		}
		if v := protoMap["https"]; v != "" {
			return v
		}
	}

	if v := protoMap["socks"]; v != "" {
		if !strings.Contains(v, "://") {
			return "socks5://" + v
		}
		return v
	}
	return ""
}

func formatProxyForLog(u *url.URL) string {
	if u == nil {
		return ""
	}
	clone := *u
	if clone.User != nil {
		if _, hasPass := clone.User.Password(); hasPass {
			clone.User = url.UserPassword(clone.User.Username(), "***")
		}
	}
	return clone.String()
}

func isLoopbackHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	if ip := net.ParseIP(host); ip != nil {
		return ip.IsLoopback()
	}
	return false
}

func proxyFromEnvNoCache(req *http.Request) (*url.URL, error) {
	if req == nil || req.URL == nil {
		return nil, nil
	}
	host := req.URL.Hostname()
	if isLoopbackHost(host) {
		return nil, nil
	}
	if isBypassedByNoProxy(host, firstEnv("NO_PROXY", "no_proxy")) {
		return nil, nil
	}

	scheme := strings.ToLower(req.URL.Scheme)
	var raw string
	switch scheme {
	case "https", "wss":
		raw = firstEnv("HTTPS_PROXY", "https_proxy")
	case "http", "ws":
		raw = firstEnv("HTTP_PROXY", "http_proxy")
	}
	if raw == "" {
		raw = firstEnv("ALL_PROXY", "all_proxy")
	}
	if raw == "" {
		return nil, nil
	}
	return normalizeProxyURL(raw)
}

// buildProxyFunc resolves proxy selection in priority order:
// 1. Explicit proxy setting (--proxy / GEMINI_MCP_PROXY / config.proxyUrl)
// 2. Environment variables (HTTPS_PROXY / HTTP_PROXY / ALL_PROXY / NO_PROXY)
// 3. OS system proxy fallback (Windows WinINET Internet Settings registry)
func buildProxyFunc(explicitProxy string) (func(*http.Request) (*url.URL, error), error) {
	trimmedExplicit := strings.TrimSpace(explicitProxy)
	if trimmedExplicit != "" {
		lower := strings.ToLower(trimmedExplicit)
		if lower == "direct" || lower == "none" {
			return func(_ *http.Request) (*url.URL, error) {
				return nil, nil
			}, nil
		}
		parsed, err := normalizeProxyURL(trimmedExplicit)
		if err != nil {
			return nil, err
		}
		return func(_ *http.Request) (*url.URL, error) {
			return parsed, nil
		}, nil
	}

	return func(req *http.Request) (*url.URL, error) {
		if req == nil || req.URL == nil {
			return nil, nil
		}

		normReq := cloneReqForHTTPProxy(req)
		proxyURL, err := proxyFromEnvNoCache(normReq)
		if err != nil {
			return nil, err
		}
		if proxyURL != nil {
			return normalizeParsedProxy(proxyURL), nil
		}

		if isBypassedByNoProxy(req.URL.Hostname(), firstEnv("NO_PROXY", "no_proxy")) {
			return nil, nil
		}

		// Only check system proxy when HTTP_PROXY / HTTPS_PROXY / ALL_PROXY env vars are unset
		if firstEnv("HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy") != "" {
			return nil, nil
		}
		return systemProxyForRequest(normReq)
	}, nil
}
