import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ToolRequestPayload, ToolResponsePayload, Workspace } from "@gemini-mcp/shared";
import { buildDiffPayload } from "./diff.js";
import {
  getCommandOutput,
  killCommand,
  killProcessTree,
  startBackgroundCommand
} from "./jobs.js";
import { resolveRealPathSafe, resolveSafePath } from "./security.js";
import { readSkillFile, scanSkills } from "./skills.js";

const IGNORED_DIRS = new Set([".git", "node_modules", ".next", ".wrangler", "dist", ".turbo"]);
const MAX_READ_BYTES = 512 * 1024;
const MAX_MEDIA_BYTES = 700 * 1024;
const MAX_CMD_OUTPUT_BYTES = 128 * 1024;

const MEDIA_FORMATS: Record<string, { mediaType: "image" | "audio" | "resource"; mimeType: string }> = {
  ".png": { mediaType: "image", mimeType: "image/png" },
  ".jpg": { mediaType: "image", mimeType: "image/jpeg" },
  ".jpeg": { mediaType: "image", mimeType: "image/jpeg" },
  ".gif": { mediaType: "image", mimeType: "image/gif" },
  ".webp": { mediaType: "image", mimeType: "image/webp" },
  ".bmp": { mediaType: "image", mimeType: "image/bmp" },
  ".mp3": { mediaType: "audio", mimeType: "audio/mpeg" },
  ".wav": { mediaType: "audio", mimeType: "audio/wav" },
  ".ogg": { mediaType: "audio", mimeType: "audio/ogg" },
  ".m4a": { mediaType: "audio", mimeType: "audio/mp4" },
  ".flac": { mediaType: "audio", mimeType: "audio/flac" },
  ".aac": { mediaType: "audio", mimeType: "audio/aac" },
  ".pdf": { mediaType: "resource", mimeType: "application/pdf" }
};

function detectMediaFormat(filePath: string): { mediaType: "image" | "audio" | "resource"; mimeType: string } | null {
  return MEDIA_FORMATS[path.extname(filePath).toLowerCase()] ?? null;
}

function looksBinary(buf: Buffer): boolean {
  return buf.subarray(0, 8192).includes(0);
}

function execShellCommand(
  command: string,
  cwd: string,
  timeoutMs: number
): Promise<{ exitCode: number; stdout: string; stderr: string; durationMs: number }> {
  const start = Date.now();
  return new Promise((resolve) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      detached: process.platform !== "win32",
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"]
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    let hardTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanupTimers = () => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (hardTimer) clearTimeout(hardTimer);
    };

    const finish = (result: { exitCode: number; stdout: string; stderr: string; durationMs: number }) => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      resolve(result);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child, "SIGTERM");
      killTimer = setTimeout(() => {
        killProcessTree(child, "SIGKILL");
      }, 500);
      killTimer.unref();
      hardTimer = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish({
          exitCode: 124,
          stdout,
          stderr: `${stderr}\n[Timed out after ${timeoutMs}ms]`.trim(),
          durationMs: Date.now() - start
        });
      }, 3000);
      hardTimer.unref();
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < MAX_CMD_OUTPUT_BYTES) {
        stdout += chunk.toString("utf8");
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_CMD_OUTPUT_BYTES) {
        stderr += chunk.toString("utf8");
      }
    });

    child.on("error", (err) => {
      finish({
        exitCode: 1,
        stdout,
        stderr: `${stderr}\n${err.message}`.trim(),
        durationMs: Date.now() - start
      });
    });

    child.on("close", (code) => {
      const durationMs = Date.now() - start;
      const suffix = timedOut ? `\n[Timed out after ${timeoutMs}ms]` : "";
      finish({
        exitCode: timedOut ? 124 : (code ?? 1),
        stdout,
        stderr: `${stderr}${suffix}`.trim(),
        durationMs
      });
    });
  });
}

function globToRegex(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, ".*")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "i");
}

function walkFiles(
  rootDir: string,
  callback: (absPath: string, relPath: string) => boolean
): void {
  const stack: Array<{ abs: string; rel: string }> = [{ abs: rootDir, rel: "" }];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.abs, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) {
        continue;
      }
      const nextAbs = path.join(current.abs, entry.name);
      const nextRel = current.rel ? `${current.rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        stack.push({ abs: nextAbs, rel: nextRel });
      } else if (entry.isFile()) {
        const shouldContinue = callback(nextAbs, nextRel);
        if (!shouldContinue) {
          return;
        }
      }
    }
  }
}

async function detectGitBranch(dirPath: string): Promise<string | null> {
  if (!fs.existsSync(dirPath)) {
    return null;
  }
  const res = await execShellCommand("git rev-parse --abbrev-ref HEAD", dirPath, 4000);
  if (res.exitCode === 0) {
    const branch = res.stdout.trim();
    return branch || null;
  }
  return null;
}

export async function handleToolRequest(req: ToolRequestPayload): Promise<ToolResponsePayload> {
  const { requestId, tool, args, workspaces, commandTimeoutMs } = req;

  try {
    if (tool === "scan_skills") {
      const autoDiscover = args.autoDiscover !== false;
      const customPaths = Array.isArray(args.customPaths)
        ? args.customPaths.filter((p): p is string => typeof p === "string")
        : [];
      return {
        type: "tool_response",
        requestId,
        ok: true,
        result: scanSkills(autoDiscover, customPaths)
      };
    }

    if (tool === "read_skill") {
      const skillName = typeof args.name === "string" ? args.name : "";
      const skillDir = typeof args.skillDir === "string" ? args.skillDir : "";
      const relFile = typeof args.file === "string" ? args.file : "SKILL.md";
      return {
        type: "tool_response",
        requestId,
        ok: true,
        result: readSkillFile(skillName, skillDir, relFile)
      };
    }

    if (tool === "verify_workspace") {
      const target = typeof args.path === "string" ? args.path : "";
      const real = resolveRealPathSafe(target);
      const exists = fs.existsSync(real) && fs.statSync(real).isDirectory();
      const gitBranch = exists ? await detectGitBranch(real) : null;
      return {
        type: "tool_response",
        requestId,
        ok: true,
        result: { exists, resolvedPath: real, gitBranch }
      };
    }

    if (tool === "get_system_info") {
      return {
        type: "tool_response",
        requestId,
        ok: true,
        result: {
          hostname: os.hostname(),
          platform: process.platform,
          arch: process.arch,
          nodeVersion: process.version,
          pid: process.pid,
          cwd: process.cwd(),
          homeDir: os.homedir(),
          workspaces: workspaces.map((w: Workspace) => ({
            id: w.id,
            name: w.name,
            path: w.path,
            enabled: w.enabled
          }))
        }
      };
    }

    if (tool === "list_dir") {
      const target = resolveSafePath(args.path, args.workspace, workspaces);
      const includeHidden = args.include_hidden === true;
      const entries = fs.readdirSync(target.resolvedPath, { withFileTypes: true });
      const items = entries
        .filter((e) => includeHidden || !e.name.startsWith("."))
        .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
        .map((e) => {
          const full = path.join(target.resolvedPath, e.name);
          let size = 0;
          try {
            if (e.isFile()) {
              size = fs.statSync(full).size;
            }
          } catch {
            // ignore
          }
          return {
            name: e.name,
            type: e.isDirectory() ? "dir" : e.isSymbolicLink() ? "symlink" : "file",
            size
          };
        });
      return {
        type: "tool_response",
        requestId,
        ok: true,
        result: { path: target.resolvedPath, workspace: target.workspace.name, entries: items }
      };
    }

    if (tool === "find_files") {
      const target = resolveSafePath(args.path, args.workspace, workspaces);
      const pattern = typeof args.pattern === "string" ? args.pattern.trim() : "";
      const maxResults = Math.max(1, Math.min(500, Number(args.max_results ?? 100) || 100));
      const regex = pattern ? globToRegex(pattern.includes("*") || pattern.includes("?") ? pattern : `*${pattern}*`) : null;
      const files: string[] = [];

      walkFiles(target.resolvedPath, (absPath, relPath) => {
        if (!regex || regex.test(path.basename(relPath)) || regex.test(relPath)) {
          files.push(absPath);
        }
        return files.length < maxResults;
      });

      return {
        type: "tool_response",
        requestId,
        ok: true,
        result: { root: target.resolvedPath, count: files.length, files }
      };
    }

    if (tool === "read_file") {
      const target = resolveSafePath(args.path, args.workspace, workspaces);
      const stat = fs.statSync(target.resolvedPath);
      if (!stat.isFile()) {
        throw new Error(`'${target.resolvedPath}' is not a file`);
      }
      const media = detectMediaFormat(target.resolvedPath);
      if (media) {
        if (stat.size > MAX_MEDIA_BYTES) {
          throw new Error(
            `Media file is ${stat.size} bytes (> ${MAX_MEDIA_BYTES} bytes WebSocket relay limit). Resize/compress it or inspect via run_command.`
          );
        }
        const buf = fs.readFileSync(target.resolvedPath);
        return {
          type: "tool_response",
          requestId,
          ok: true,
          result: {
            path: target.resolvedPath,
            encoding: "base64",
            mediaType: media.mediaType,
            mimeType: media.mimeType,
            sizeBytes: buf.length,
            data: buf.toString("base64")
          }
        };
      }
      if (stat.size > MAX_READ_BYTES && args.start_line === undefined) {
        throw new Error(
          `File is ${stat.size} bytes (> ${MAX_READ_BYTES} bytes). Pass start_line and end_line to read a range.`
        );
      }
      const buf = fs.readFileSync(target.resolvedPath);
      if (looksBinary(buf)) {
        throw new Error(
          `File '${target.resolvedPath}' appears to be an unsupported binary file (${buf.length} bytes). Supported non-text formats: PNG, JPEG, GIF, WebP, BMP, PDF, MP3, WAV, OGG, M4A, FLAC, AAC.`
        );
      }
      const raw = buf.toString("utf8");
      const lines = raw.split("\n");
      const start = Math.max(1, Number(args.start_line ?? 1) || 1);
      const end = Math.min(lines.length, Number(args.end_line ?? lines.length) || lines.length);
      const slice = lines.slice(start - 1, end).map((line, i) => `${start + i}: ${line}`).join("\n");

      return {
        type: "tool_response",
        requestId,
        ok: true,
        result: {
          path: target.resolvedPath,
          totalLines: lines.length,
          startLine: start,
          endLine: end,
          content: slice
        }
      };
    }

    if (tool === "write_file") {
      const target = resolveSafePath(args.path, args.workspace, workspaces);
      const newContent = typeof args.content === "string" ? args.content : "";
      const existed = fs.existsSync(target.resolvedPath);
      const oldContent = existed ? fs.readFileSync(target.resolvedPath, "utf8") : "";

      fs.mkdirSync(path.dirname(target.resolvedPath), { recursive: true });
      fs.writeFileSync(target.resolvedPath, newContent, "utf8");

      const operation = existed ? "write" : "create";
      const diff = buildDiffPayload({
        filePath: target.resolvedPath,
        oldContent,
        newContent,
        operation,
        workspace: target.workspace,
        summary: existed ? `Overwrote ${target.relativePath}` : `Created ${target.relativePath}`
      });

      return {
        type: "tool_response",
        requestId,
        ok: true,
        diff,
        result: {
          path: target.resolvedPath,
          operation,
          additions: diff.additions,
          deletions: diff.deletions
        }
      };
    }

    if (tool === "edit_file") {
      const target = resolveSafePath(args.path, args.workspace, workspaces);
      if (!fs.existsSync(target.resolvedPath)) {
        throw new Error(`File not found: ${target.resolvedPath}`);
      }
      const searchStr = typeof args.target === "string" ? args.target : "";
      const replaceStr = typeof args.replacement === "string" ? args.replacement : "";
      const replaceAll = args.replace_all === true;

      if (!searchStr) {
        throw new Error("'target' must be a non-empty string");
      }

      const oldContent = fs.readFileSync(target.resolvedPath, "utf8");
      const firstIdx = oldContent.indexOf(searchStr);
      if (firstIdx === -1) {
        throw new Error("Target text not found in file. Read the file first to verify exact whitespace.");
      }

      let newContent: string;
      let occurrences = 0;
      if (replaceAll) {
        const parts = oldContent.split(searchStr);
        occurrences = parts.length - 1;
        newContent = parts.join(replaceStr);
      } else {
        const secondIdx = oldContent.indexOf(searchStr, firstIdx + searchStr.length);
        if (secondIdx !== -1) {
          throw new Error(
            "Target text matched multiple locations. Include more surrounding lines or pass replace_all=true."
          );
        }
        occurrences = 1;
        newContent =
          oldContent.slice(0, firstIdx) +
          replaceStr +
          oldContent.slice(firstIdx + searchStr.length);
      }

      fs.writeFileSync(target.resolvedPath, newContent, "utf8");
      const diff = buildDiffPayload({
        filePath: target.resolvedPath,
        oldContent,
        newContent,
        operation: "edit",
        workspace: target.workspace,
        summary: `Edited ${target.relativePath} (${occurrences} replacement${occurrences > 1 ? "s" : ""})`
      });

      return {
        type: "tool_response",
        requestId,
        ok: true,
        diff,
        result: {
          path: target.resolvedPath,
          occurrences,
          additions: diff.additions,
          deletions: diff.deletions
        }
      };
    }

    if (tool === "delete_file") {
      const target = resolveSafePath(args.path, args.workspace, workspaces);
      if (!fs.existsSync(target.resolvedPath)) {
        throw new Error(`File not found: ${target.resolvedPath}`);
      }
      const stat = fs.statSync(target.resolvedPath);
      if (!stat.isFile()) {
        throw new Error(`'${target.resolvedPath}' is not a regular file`);
      }
      const oldContent = fs.readFileSync(target.resolvedPath, "utf8");
      fs.unlinkSync(target.resolvedPath);

      const diff = buildDiffPayload({
        filePath: target.resolvedPath,
        oldContent,
        newContent: "",
        operation: "delete",
        workspace: target.workspace,
        summary: `Deleted ${target.relativePath}`
      });

      return {
        type: "tool_response",
        requestId,
        ok: true,
        diff,
        result: { deleted: target.resolvedPath }
      };
    }

    if (tool === "grep_search") {
      const target = resolveSafePath(args.path, args.workspace, workspaces);
      const query = typeof args.query === "string" ? args.query : "";
      if (!query) {
        throw new Error("'query' must be non-empty");
      }
      const isRegex = args.is_regex === true;
      const caseSensitive = args.case_sensitive !== false;
      const maxResults = Math.max(1, Math.min(300, Number(args.max_results ?? 100) || 100));

      const matcher = isRegex
        ? new RegExp(query, caseSensitive ? "" : "i")
        : null;
      const needleLower = caseSensitive ? query : query.toLowerCase();

      const matches: Array<{ file: string; line: number; text: string }> = [];

      const scanFile = (filePath: string): boolean => {
        let stat: fs.Stats;
        try {
          stat = fs.statSync(filePath);
        } catch {
          return true;
        }
        if (stat.size > MAX_READ_BYTES) {
          return true;
        }
        let buf: Buffer;
        try {
          buf = fs.readFileSync(filePath);
        } catch {
          return true;
        }
        // Skip likely binary files
        if (buf.includes(0)) {
          return true;
        }
        const lines = buf.toString("utf8").split("\n");
        for (let i = 0; i < lines.length; i++) {
          const lineText = lines[i]!;
          const hit = matcher
            ? matcher.test(lineText)
            : (caseSensitive ? lineText : lineText.toLowerCase()).includes(needleLower);
          if (hit) {
            matches.push({
              file: filePath,
              line: i + 1,
              text: lineText.slice(0, 300)
            });
            if (matches.length >= maxResults) {
              return false;
            }
          }
        }
        return true;
      };

      const rootStat = fs.statSync(target.resolvedPath);
      if (rootStat.isFile()) {
        scanFile(target.resolvedPath);
      } else {
        walkFiles(target.resolvedPath, (absPath) => scanFile(absPath));
      }

      return {
        type: "tool_response",
        requestId,
        ok: true,
        result: { count: matches.length, matches }
      };
    }

    if (tool === "run_command") {
      const command = typeof args.command === "string" ? args.command : "";
      const target = resolveSafePath(args.cwd, args.workspace, workspaces);
      const stat = fs.statSync(target.resolvedPath);
      if (!stat.isDirectory()) {
        throw new Error(`cwd '${target.resolvedPath}' is not a directory`);
      }
      const cmdResult = await execShellCommand(command, target.resolvedPath, commandTimeoutMs);
      return {
        type: "tool_response",
        requestId,
        ok: true,
        commandResult: {
          ...cmdResult,
          cwd: target.resolvedPath
        },
        result: cmdResult
      };
    }

    if (tool === "start_background_command") {
      const command = typeof args.command === "string" ? args.command : "";
      const target = resolveSafePath(args.cwd, args.workspace, workspaces);
      const stat = fs.statSync(target.resolvedPath);
      if (!stat.isDirectory()) {
        throw new Error(`cwd '${target.resolvedPath}' is not a directory`);
      }
      return {
        type: "tool_response",
        requestId,
        ok: true,
        result: startBackgroundCommand(command, target.resolvedPath)
      };
    }

    if (tool === "get_command_output") {
      const jobId = typeof args.job_id === "string" ? args.job_id : "";
      const tailLines = typeof args.tail_lines === "number" ? args.tail_lines : 0;
      const waitMs = typeof args.wait_ms === "number" ? args.wait_ms : 0;
      return {
        type: "tool_response",
        requestId,
        ok: true,
        result: await getCommandOutput(jobId, tailLines, waitMs)
      };
    }

    if (tool === "kill_command") {
      const jobId = typeof args.job_id === "string" ? args.job_id : "";
      return {
        type: "tool_response",
        requestId,
        ok: true,
        result: await killCommand(jobId)
      };
    }

    if (tool === "git_status") {
      const target = resolveSafePath(args.path, args.workspace, workspaces);
      const res = await execShellCommand("git status --short --branch", target.resolvedPath, 10_000);
      return {
        type: "tool_response",
        requestId,
        ok: res.exitCode === 0,
        ...(res.exitCode !== 0 ? { error: res.stderr || "git status failed" } : {}),
        result: { cwd: target.resolvedPath, output: res.stdout, stderr: res.stderr }
      };
    }

    if (tool === "git_diff") {
      const target = resolveSafePath(args.path, args.workspace, workspaces);
      const stagedFlag = args.staged === true ? " --staged" : "";
      const stat = fs.statSync(target.resolvedPath);
      const cwd = stat.isDirectory() ? target.resolvedPath : path.dirname(target.resolvedPath);
      const fileArg = stat.isFile() ? ` -- ${JSON.stringify(target.resolvedPath)}` : "";
      const res = await execShellCommand(`git diff${stagedFlag}${fileArg}`, cwd, 15_000);
      return {
        type: "tool_response",
        requestId,
        ok: res.exitCode === 0,
        ...(res.exitCode !== 0 ? { error: res.stderr || "git diff failed" } : {}),
        result: { cwd, diff: res.stdout, stderr: res.stderr }
      };
    }

    return {
      type: "tool_response",
      requestId,
      ok: false,
      error: `Unsupported client tool: ${tool}`
    };
  } catch (err) {
    return {
      type: "tool_response",
      requestId,
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}
