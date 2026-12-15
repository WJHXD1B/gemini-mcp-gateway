import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";

const MAX_BACKGROUND_JOBS = 20;
const MAX_WAIT_POLL_MS = 10_000;
const MAX_JOB_OUTPUT_BYTES = 128 * 1024;

export interface BackgroundJobSnapshot {
  job_id: string;
  pid: number | null;
  command: string;
  cwd: string;
  status: "running" | "exited" | "killed";
  running: boolean;
  exit_code: number | null;
  stdout: string;
  stderr: string;
  duration_ms: number;
}

interface BackgroundJob {
  id: string;
  command: string;
  cwd: string;
  child: ChildProcess;
  pid: number | null;
  status: "running" | "exited" | "killed";
  killed: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  startedAt: number;
  finishedAt: number | null;
  donePromise: Promise<void>;
  resolveDone: () => void;
}

const jobs = new Map<string, BackgroundJob>();
const jobOrder: string[] = [];

export function killProcessTree(child: ChildProcess, signal: NodeJS.Signals): void {
  const pid = child.pid;
  if (!pid) {
    try {
      child.kill(signal);
    } catch {
      // ignore
    }
    return;
  }
  if (process.platform === "win32") {
    try {
      spawn("taskkill", ["/T", "/F", "/PID", String(pid)], {
        stdio: "ignore",
        windowsHide: true
      });
    } catch {
      try {
        child.kill();
      } catch {
        // ignore
      }
    }
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // ignore
    }
  }
}

function pruneFinishedJobs(): void {
  if (jobOrder.length <= MAX_BACKGROUND_JOBS) return;
  let toRemove = jobOrder.length - MAX_BACKGROUND_JOBS;
  for (let i = 0; i < jobOrder.length && toRemove > 0; ) {
    const id = jobOrder[i]!;
    const job = jobs.get(id);
    if (!job || job.status !== "running") {
      jobs.delete(id);
      jobOrder.splice(i, 1);
      toRemove -= 1;
      continue;
    }
    i += 1;
  }
}

function tailLinesText(text: string, tailLines: number): string {
  if (!tailLines || tailLines <= 0 || !text) return text;
  const trimmed = text.endsWith("\n") ? text.slice(0, -1) : text;
  const lines = trimmed.split("\n");
  if (lines.length <= tailLines) return text;
  return lines.slice(-tailLines).join("\n");
}

function snapshotJob(job: BackgroundJob, tailLines = 0): BackgroundJobSnapshot {
  const durationMs = (job.finishedAt ?? Date.now()) - job.startedAt;
  return {
    job_id: job.id,
    pid: job.pid,
    command: job.command,
    cwd: job.cwd,
    status: job.status,
    running: job.status === "running",
    exit_code: job.exitCode,
    stdout: tailLinesText(job.stdout, tailLines),
    stderr: tailLinesText(job.stderr.trim(), tailLines),
    duration_ms: durationMs
  };
}

export function startBackgroundCommand(command: string, cwd: string): BackgroundJobSnapshot {
  if (!command.trim()) {
    throw new Error("Missing required parameter: command");
  }

  const child = spawn(command, {
    cwd,
    shell: true,
    detached: process.platform !== "win32",
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"]
  });

  let resolveDone!: () => void;
  const donePromise = new Promise<void>((resolve) => {
    resolveDone = resolve;
  });

  const job: BackgroundJob = {
    id: `job_${crypto.randomBytes(6).toString("hex")}`,
    command,
    cwd,
    child,
    pid: child.pid ?? null,
    status: "running",
    killed: false,
    exitCode: null,
    stdout: "",
    stderr: "",
    startedAt: Date.now(),
    finishedAt: null,
    donePromise,
    resolveDone
  };

  child.stdout?.on("data", (chunk: Buffer) => {
    if (job.stdout.length < MAX_JOB_OUTPUT_BYTES) {
      job.stdout += chunk.toString("utf8");
    }
  });

  child.stderr?.on("data", (chunk: Buffer) => {
    if (job.stderr.length < MAX_JOB_OUTPUT_BYTES) {
      job.stderr += chunk.toString("utf8");
    }
  });

  child.on("error", (err) => {
    if (job.status === "running") {
      job.stderr = `${job.stderr}\n${err.message}`.trim();
      job.exitCode = 1;
      job.finishedAt = Date.now();
      job.status = job.killed ? "killed" : "exited";
      job.resolveDone();
    }
  });

  child.on("close", (code) => {
    if (job.status === "running") {
      job.exitCode = code ?? (job.killed ? 143 : 1);
      job.finishedAt = Date.now();
      job.status = job.killed ? "killed" : "exited";
      job.resolveDone();
    }
  });

  jobs.set(job.id, job);
  jobOrder.push(job.id);
  pruneFinishedJobs();

  return snapshotJob(job);
}

export async function getCommandOutput(
  jobId: string,
  tailLines = 0,
  waitMs = 0
): Promise<BackgroundJobSnapshot> {
  const needle = jobId.trim();
  if (!needle) {
    throw new Error("Missing required parameter: job_id");
  }
  const job = jobs.get(needle);
  if (!job) {
    throw new Error(`Background job '${needle}' not found`);
  }

  if (waitMs > 0 && job.status === "running") {
    const clamped = Math.min(MAX_WAIT_POLL_MS, Math.max(0, waitMs));
    await Promise.race([
      job.donePromise,
      new Promise<void>((resolve) => setTimeout(resolve, clamped))
    ]);
  }

  return snapshotJob(job, tailLines);
}

export async function killCommand(jobId: string): Promise<BackgroundJobSnapshot> {
  const needle = jobId.trim();
  if (!needle) {
    throw new Error("Missing required parameter: job_id");
  }
  const job = jobs.get(needle);
  if (!job) {
    throw new Error(`Background job '${needle}' not found`);
  }

  if (job.status === "running") {
    job.killed = true;
    killProcessTree(job.child, "SIGTERM");
    const killTimer = setTimeout(() => {
      if (job.status === "running") {
        killProcessTree(job.child, "SIGKILL");
      }
    }, 500);
    killTimer.unref();

    await Promise.race([
      job.donePromise,
      new Promise<void>((resolve) => setTimeout(resolve, 3500))
    ]);

    if (job.status === "running") {
      job.child.stdout?.destroy();
      job.child.stderr?.destroy();
      job.status = "killed";
      job.finishedAt = Date.now();
      job.exitCode = 137;
      job.resolveDone();
    }
  }

  return snapshotJob(job);
}

export function killAllBackgroundJobs(): void {
  for (const job of jobs.values()) {
    if (job.status === "running") {
      job.killed = true;
      killProcessTree(job.child, "SIGKILL");
      job.child.stdout?.destroy();
      job.child.stderr?.destroy();
      job.status = "killed";
      job.finishedAt = Date.now();
      job.resolveDone();
    }
  }
}
