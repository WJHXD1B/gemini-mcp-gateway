package tools

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os/exec"
	"runtime"
	"strings"
	"sync"
	"time"
)

const (
	maxBackgroundJobs = 20
	maxWaitPollMs     = 10000
)

type backgroundJob struct {
	id         string
	command    string
	cwd        string
	cancel     context.CancelFunc
	done       chan struct{}
	stdout     limitedBuffer
	stderr     limitedBuffer
	startedAt  time.Time

	mu         sync.Mutex
	pid        int
	status     string // "running" | "exited" | "killed"
	exitCode   *int
	killed     bool
	finishedAt time.Time
}

var (
	bgJobsMu sync.Mutex
	bgJobs   = make(map[string]*backgroundJob)
	bgOrder  []string
)

func generateJobID() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return "job_" + hex.EncodeToString(b)
}

func pruneFinishedJobsLocked() {
	if len(bgOrder) <= maxBackgroundJobs {
		return
	}
	kept := make([]string, 0, len(bgOrder))
	toRemove := len(bgOrder) - maxBackgroundJobs
	for _, id := range bgOrder {
		job := bgJobs[id]
		if job != nil && toRemove > 0 {
			job.mu.Lock()
			isRunning := job.status == "running"
			job.mu.Unlock()
			if !isRunning {
				delete(bgJobs, id)
				toRemove--
				continue
			}
		}
		kept = append(kept, id)
	}
	bgOrder = kept
}

func tailStringLines(text string, tailLines int) string {
	if tailLines <= 0 || text == "" {
		return text
	}
	lines := strings.Split(strings.TrimSuffix(text, "\n"), "\n")
	if len(lines) <= tailLines {
		return text
	}
	return strings.Join(lines[len(lines)-tailLines:], "\n")
}

func (j *backgroundJob) snapshot(tailLines int) map[string]any {
	j.mu.Lock()
	pid := j.pid
	status := j.status
	exitCode := j.exitCode
	finishedAt := j.finishedAt
	j.mu.Unlock()

	var durationMs int64
	if !finishedAt.IsZero() {
		durationMs = finishedAt.Sub(j.startedAt).Milliseconds()
	} else {
		durationMs = time.Since(j.startedAt).Milliseconds()
	}

	outStr := tailStringLines(j.stdout.String(), tailLines)
	errStr := tailStringLines(strings.TrimSpace(j.stderr.String()), tailLines)

	res := map[string]any{
		"job_id":      j.id,
		"pid":         pid,
		"command":     j.command,
		"cwd":         j.cwd,
		"status":      status,
		"running":     status == "running",
		"stdout":      outStr,
		"stderr":      errStr,
		"duration_ms": durationMs,
	}
	if exitCode != nil {
		res["exit_code"] = *exitCode
	} else {
		res["exit_code"] = nil
	}
	return res
}

func StartBackgroundCommand(command, cwd string) (map[string]any, error) {
	if strings.TrimSpace(command) == "" {
		return nil, errors.New("missing required parameter: command")
	}

	ctx, cancel := context.WithCancel(context.Background())
	var cmd *exec.Cmd
	if runtime.GOOS == "windows" {
		cmd = exec.CommandContext(ctx, "cmd", "/C", command)
	} else {
		cmd = exec.CommandContext(ctx, "sh", "-c", command)
	}
	cmd.Dir = cwd
	configureProcessGroup(cmd)

	job := &backgroundJob{
		id:        generateJobID(),
		command:   command,
		cwd:       cwd,
		cancel:    cancel,
		done:      make(chan struct{}),
		startedAt: time.Now(),
		status:    "running",
	}
	job.stdout.max = maxCmdOutputBytes
	job.stderr.max = maxCmdOutputBytes
	cmd.Stdout = &job.stdout
	cmd.Stderr = &job.stderr

	if err := cmd.Start(); err != nil {
		cancel()
		return nil, err
	}

	job.mu.Lock()
	if cmd.Process != nil {
		job.pid = cmd.Process.Pid
	}
	job.mu.Unlock()

	bgJobsMu.Lock()
	bgJobs[job.id] = job
	bgOrder = append(bgOrder, job.id)
	pruneFinishedJobsLocked()
	bgJobsMu.Unlock()

	go func() {
		defer close(job.done)
		defer cancel()
		err := cmd.Wait()

		code := 0
		if err != nil {
			var exitErr *exec.ExitError
			if errors.As(err, &exitErr) {
				code = exitErr.ExitCode()
			} else {
				code = 1
			}
		}

		job.mu.Lock()
		job.finishedAt = time.Now()
		job.exitCode = &code
		if job.killed {
			job.status = "killed"
		} else {
			job.status = "exited"
		}
		job.mu.Unlock()
	}()

	return job.snapshot(0), nil
}

func GetCommandOutput(jobID string, tailLines int, waitMs int) (map[string]any, error) {
	needle := strings.TrimSpace(jobID)
	if needle == "" {
		return nil, errors.New("missing required parameter: job_id")
	}

	bgJobsMu.Lock()
	job := bgJobs[needle]
	bgJobsMu.Unlock()
	if job == nil {
		return nil, fmt.Errorf("background job '%s' not found", needle)
	}

	if waitMs > 0 {
		if waitMs > maxWaitPollMs {
			waitMs = maxWaitPollMs
		}
		select {
		case <-job.done:
		case <-time.After(time.Duration(waitMs) * time.Millisecond):
		}
	}

	return job.snapshot(tailLines), nil
}

func KillCommand(jobID string) (map[string]any, error) {
	needle := strings.TrimSpace(jobID)
	if needle == "" {
		return nil, errors.New("missing required parameter: job_id")
	}

	bgJobsMu.Lock()
	job := bgJobs[needle]
	bgJobsMu.Unlock()
	if job == nil {
		return nil, fmt.Errorf("background job '%s' not found", needle)
	}

	job.mu.Lock()
	wasRunning := job.status == "running"
	if wasRunning {
		job.killed = true
	}
	job.mu.Unlock()

	if wasRunning {
		job.cancel()
		select {
		case <-job.done:
		case <-time.After(4 * time.Second):
		}
	}

	return job.snapshot(0), nil
}

func KillAllBackgroundJobs() {
	bgJobsMu.Lock()
	jobs := make([]*backgroundJob, 0, len(bgJobs))
	for _, job := range bgJobs {
		jobs = append(jobs, job)
	}
	bgJobsMu.Unlock()

	for _, job := range jobs {
		job.mu.Lock()
		wasRunning := job.status == "running"
		if wasRunning {
			job.killed = true
		}
		job.mu.Unlock()
		if wasRunning {
			job.cancel()
			select {
			case <-job.done:
			case <-time.After(2 * time.Second):
			}
		}
	}
}
