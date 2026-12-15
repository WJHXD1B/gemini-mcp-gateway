import fs from "node:fs";
import path from "node:path";
import type { Workspace } from "@gemini-mcp/shared";

export interface ResolvedWorkspacePath {
  resolvedPath: string;
  workspace: Workspace;
  relativePath: string;
}

/**
 * Resolves the realpath of an existing file/dir, or for a not-yet-existing path,
 * walks up to the nearest existing ancestor, takes its realpath, and re-attaches
 * the remaining segments. Prevents symlink and '..' traversal escapes.
 */
export function resolveRealPathSafe(targetPath: string): string {
  const abs = path.resolve(targetPath);
  const missingSegments: string[] = [];
  let cursor = abs;

  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      break;
    }
    missingSegments.unshift(path.basename(cursor));
    cursor = parent;
  }

  const realBase = fs.existsSync(cursor) ? fs.realpathSync(cursor) : cursor;
  return path.join(realBase, ...missingSegments);
}

export function isInsideRoot(candidate: string, root: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function resolveSafePath(
  inputPath: unknown,
  workspaceArg: unknown,
  workspaces: Workspace[]
): ResolvedWorkspacePath {
  const enabled = workspaces.filter((w) => w.enabled);
  if (enabled.length === 0) {
    throw new Error("No enabled workspaces are registered. Add and enable a workspace in the WebUI.");
  }

  let matchedWs: Workspace | undefined;
  if (typeof workspaceArg === "string" && workspaceArg.trim().length > 0) {
    const needle = workspaceArg.trim();
    matchedWs = enabled.find((w) => w.id === needle || w.name === needle || w.path === needle);
    if (!matchedWs) {
      throw new Error(`Enabled workspace '${needle}' not found.`);
    }
  }

  const rawPath = typeof inputPath === "string" ? inputPath.trim() : "";
  if (!rawPath) {
    if (matchedWs) {
      const realRoot = resolveRealPathSafe(matchedWs.path);
      return { resolvedPath: realRoot, workspace: matchedWs, relativePath: "." };
    }
    if (enabled.length === 1) {
      const only = enabled[0]!;
      return { resolvedPath: resolveRealPathSafe(only.path), workspace: only, relativePath: "." };
    }
    throw new Error("Missing 'path' argument.");
  }

  let candidateAbs: string;
  if (path.isAbsolute(rawPath)) {
    candidateAbs = rawPath;
  } else {
    const baseWs =
      matchedWs ??
      (enabled.length === 1
        ? enabled[0]!
        : (() => {
            throw new Error(
              "Relative path requires 'workspace' argument when multiple workspaces are enabled."
            );
          })());
    candidateAbs = path.join(baseWs.path, rawPath);
  }

  const realCandidate = resolveRealPathSafe(candidateAbs);

  // Check against matched workspace or find matching enabled workspace
  const candidates = matchedWs ? [matchedWs] : enabled;
  for (const ws of candidates) {
    const realRoot = resolveRealPathSafe(ws.path);
    if (isInsideRoot(realCandidate, realRoot)) {
      const rel = path.relative(realRoot, realCandidate) || ".";
      return { resolvedPath: realCandidate, workspace: ws, relativePath: rel };
    }
  }

  throw new Error(
    `Access denied: '${rawPath}' resolves outside enabled workspace boundaries.`
  );
}
