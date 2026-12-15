//go:build !windows

package tools

import (
	"errors"
	"os"
	"os/exec"
	"syscall"
	"time"
)

// configureProcessGroup isolates the child into its own process group so
// cancellation kills the entire spawned tree instead of leaving orphan children
// holding stdio pipes open.
func configureProcessGroup(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.WaitDelay = 3 * time.Second
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		pgid := cmd.Process.Pid
		if pgid <= 0 {
			return nil
		}

		// Graceful shutdown for the entire process group first
		err := syscall.Kill(-pgid, syscall.SIGTERM)
		if errors.Is(err, syscall.ESRCH) {
			return os.ErrProcessDone
		}

		deadline := time.Now().Add(500 * time.Millisecond)
		for time.Now().Before(deadline) {
			if probeErr := syscall.Kill(-pgid, 0); errors.Is(probeErr, syscall.ESRCH) {
				return nil
			}
			time.Sleep(50 * time.Millisecond)
		}

		// Force-kill remaining processes in the group and the leader itself
		_ = syscall.Kill(-pgid, syscall.SIGKILL)
		_ = syscall.Kill(pgid, syscall.SIGKILL)
		return nil
	}
}
