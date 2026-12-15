package tools

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestExecShellCommandTimeoutKillsProcessTreeAndPreservesOutput(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX process-group test runs on Unix")
	}

	tmpDir := t.TempDir()
	pidFile := filepath.Join(tmpDir, "child.pid")
	cmd := fmt.Sprintf("echo before_timeout && sleep 30 & echo $! > %q && wait", pidFile)

	code, stdout, stderr, durationMs := execShellCommand(cmd, tmpDir, 600)

	if code != 124 {
		t.Fatalf("expected exit code 124 on timeout, got %d (stdout=%q stderr=%q)", code, stdout, stderr)
	}
	if !strings.Contains(stdout, "before_timeout") {
		t.Fatalf("expected stdout to preserve 'before_timeout', got %q", stdout)
	}
	if !strings.Contains(stderr, "[Timed out]") {
		t.Fatalf("expected stderr to include '[Timed out]', got %q", stderr)
	}
	if durationMs > 5000 {
		t.Fatalf("expected timeout to return promptly (<5000ms), took %dms", durationMs)
	}

	rawPid, err := os.ReadFile(pidFile)
	if err != nil {
		t.Fatalf("expected child pid file to exist: %v", err)
	}
	childPid, err := strconv.Atoi(strings.TrimSpace(string(rawPid)))
	if err != nil || childPid <= 0 {
		t.Fatalf("invalid child pid %q: %v", string(rawPid), err)
	}

	// Give OS brief moment to reap killed descendant if needed
	time.Sleep(100 * time.Millisecond)
	if err := syscall.Kill(childPid, 0); err == nil {
		_ = syscall.Kill(childPid, syscall.SIGKILL)
		t.Fatalf("expected descendant process %d to be terminated on timeout, but it is still alive", childPid)
	}
}

func TestBackgroundCommandLifecycle(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX background command test runs on Unix")
	}

	tmpDir := t.TempDir()
	pidFile := filepath.Join(tmpDir, "bg.pid")
	cmd := fmt.Sprintf("echo bg_hello && sleep 30 & echo $! > %q && wait", pidFile)

	started, err := StartBackgroundCommand(cmd, tmpDir)
	if err != nil {
		t.Fatalf("StartBackgroundCommand failed: %v", err)
	}
	jobID, _ := started["job_id"].(string)
	if jobID == "" {
		t.Fatalf("expected non-empty job_id, got %v", started)
	}

	polled, err := GetCommandOutput(jobID, 0, 400)
	if err != nil {
		t.Fatalf("GetCommandOutput failed: %v", err)
	}
	if polled["status"] != "running" {
		t.Fatalf("expected job status 'running', got %v", polled)
	}
	outStr, _ := polled["stdout"].(string)
	if !strings.Contains(outStr, "bg_hello") {
		t.Fatalf("expected stdout to include 'bg_hello', got %q", outStr)
	}

	killed, err := KillCommand(jobID)
	if err != nil {
		t.Fatalf("KillCommand failed: %v", err)
	}
	if killed["status"] != "killed" {
		t.Fatalf("expected killed status, got %v", killed)
	}

	rawPid, err := os.ReadFile(pidFile)
	if err != nil {
		t.Fatalf("expected pid file: %v", err)
	}
	childPid, _ := strconv.Atoi(strings.TrimSpace(string(rawPid)))
	if childPid > 0 {
		time.Sleep(100 * time.Millisecond)
		if err := syscall.Kill(childPid, 0); err == nil {
			_ = syscall.Kill(childPid, syscall.SIGKILL)
			t.Fatalf("expected background child %d to be killed", childPid)
		}
	}
}
