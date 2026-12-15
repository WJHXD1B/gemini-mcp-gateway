//go:build windows

package ws

import (
	"encoding/binary"
	"net/http"
	"net/url"
	"syscall"
	"unsafe"
)

func regQueryDWORD(key syscall.Handle, valueName string) (uint32, bool) {
	namePtr, err := syscall.UTF16PtrFromString(valueName)
	if err != nil {
		return 0, false
	}
	var typ uint32
	var buf [4]byte
	size := uint32(len(buf))
	err = syscall.RegQueryValueEx(key, namePtr, nil, &typ, &buf[0], &size)
	if err != nil || typ != syscall.REG_DWORD || size < 4 {
		return 0, false
	}
	return binary.LittleEndian.Uint32(buf[:]), true
}

func regQueryString(key syscall.Handle, valueName string) (string, bool) {
	namePtr, err := syscall.UTF16PtrFromString(valueName)
	if err != nil {
		return "", false
	}
	var typ uint32
	var size uint32
	err = syscall.RegQueryValueEx(key, namePtr, nil, &typ, nil, &size)
	if err != nil || (typ != syscall.REG_SZ && typ != syscall.REG_EXPAND_SZ) || size < 2 {
		return "", false
	}
	buf := make([]uint16, size/2+1)
	err = syscall.RegQueryValueEx(key, namePtr, nil, &typ, (*byte)(unsafe.Pointer(&buf[0])), &size)
	if err != nil {
		return "", false
	}
	return syscall.UTF16ToString(buf[:size/2]), true
}

func systemProxyForRequest(req *http.Request) (*url.URL, error) {
	if req == nil || req.URL == nil {
		return nil, nil
	}
	subKey, err := syscall.UTF16PtrFromString(`Software\Microsoft\Windows\CurrentVersion\Internet Settings`)
	if err != nil {
		return nil, nil
	}
	var handle syscall.Handle
	if err := syscall.RegOpenKeyEx(syscall.HKEY_CURRENT_USER, subKey, 0, syscall.KEY_QUERY_VALUE, &handle); err != nil {
		return nil, nil
	}
	defer syscall.RegCloseKey(handle)

	enable, ok := regQueryDWORD(handle, "ProxyEnable")
	if !ok || enable != 1 {
		return nil, nil
	}

	server, ok := regQueryString(handle, "ProxyServer")
	if !ok || server == "" {
		return nil, nil
	}

	if override, ok := regQueryString(handle, "ProxyOverride"); ok && override != "" {
		if isBypassedByNoProxy(req.URL.Hostname(), override) {
			return nil, nil
		}
	}

	raw := parseWindowsProxyServer(server, req.URL.Scheme)
	if raw == "" {
		return nil, nil
	}
	return normalizeProxyURL(raw)
}
