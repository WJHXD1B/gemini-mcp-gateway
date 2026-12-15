import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SkillSummary } from "@gemini-mcp/shared";
import { isInsideRoot, resolveRealPathSafe } from "./security.js";

const MAX_SCANNED_SKILLS = 100;
const MAX_SKILL_DEPTH = 4;
const MAX_SKILL_READ_BYTES = 512 * 1024;
const MAX_SKILL_DESC_CHARS = 280;
const IGNORED_SKILL_DIRS = new Set([".git", "node_modules", ".next", ".wrangler", "dist", "build", "vendor", ".turbo"]);

function expandHomePath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed === "~" || trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    const home = os.homedir();
    if (home) {
      return trimmed === "~" ? home : path.join(home, trimmed.slice(2));
    }
  }
  return trimmed;
}

function unquoteYamlValue(val: string): string {
  const v = val.trim();
  if (v.length >= 2) {
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      return v.slice(1, -1).trim();
    }
  }
  return v;
}

function parseSkillMarkdown(content: string, fallbackName: string): { name: string; description: string } {
  const normalized = content.replace(/\r\n/g, "\n").replace(/^\uFEFF/, "");
  let body = normalized;
  let name = "";
  let description = "";

  if (normalized.startsWith("---\n")) {
    const rest = normalized.slice(4);
    const endIdx = rest.indexOf("\n---");
    if (endIdx >= 0) {
      const fm = rest.slice(0, endIdx);
      body = rest.slice(endIdx + 4).replace(/^\n/, "");

      const lines = fm.split("\n");
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (!line || line[0] === " " || line[0] === "\t" || line.trim().startsWith("#")) {
          continue;
        }
        const colon = line.indexOf(":");
        if (colon <= 0) continue;
        const key = line.slice(0, colon).trim().toLowerCase();
        let val = line.slice(colon + 1).trim();

        if (val === "|" || val === "|-" || val === ">" || val === ">-") {
          const blockLines: string[] = [];
          for (let j = i + 1; j < lines.length; j++) {
            const nextLine = lines[j]!;
            if (!nextLine.trim()) {
              if (blockLines.length > 0) blockLines.push("");
              i = j;
              continue;
            }
            if (nextLine[0] !== " " && nextLine[0] !== "\t") {
              break;
            }
            blockLines.push(nextLine.trim());
            i = j;
          }
          val = blockLines.join(" ");
        } else {
          val = unquoteYamlValue(val);
        }

        if (key === "name" && val) {
          name = val;
        } else if (key === "description" && val) {
          description = val;
        }
      }
    }
  }

  if (!name) {
    name = fallbackName;
  }

  if (!description) {
    let inFence = false;
    for (const line of body.split("\n")) {
      const trimmed = line.trim();
      if (trimmed.startsWith("```")) {
        inFence = !inFence;
        continue;
      }
      if (inFence || !trimmed || trimmed.startsWith("#")) {
        continue;
      }
      description = trimmed;
      break;
    }
  }

  description = description.replace(/\s+/g, " ").trim();
  if (description.length > MAX_SKILL_DESC_CHARS) {
    description = `${description.slice(0, MAX_SKILL_DESC_CHARS - 1)}…`;
  }
  return { name, description };
}

export function scanSkills(
  autoDiscover: boolean,
  customPaths: string[]
): { skills: SkillSummary[]; scannedRoots: string[] } {
  const specs: Array<{ source: string; path: string }> = [];
  for (const p of customPaths) {
    const expanded = expandHomePath(p);
    if (expanded) {
      specs.push({ source: "custom", path: expanded });
    }
  }
  if (autoDiscover) {
    specs.push(
      { source: "agents", path: expandHomePath("~/.agents/skills") },
      { source: "codex", path: expandHomePath("~/.codex/skills") },
      { source: "claude", path: expandHomePath("~/.claude/skills") },
      { source: "gemini", path: expandHomePath("~/.gemini/skills") }
    );
  }

  const seenRoots = new Set<string>();
  const seenSkillNames = new Set<string>();
  const scannedRoots: string[] = [];
  const skills: SkillSummary[] = [];

  for (const spec of specs) {
    let realRoot: string;
    try {
      realRoot = resolveRealPathSafe(spec.path);
      if (!fs.existsSync(realRoot) || !fs.statSync(realRoot).isDirectory()) {
        continue;
      }
    } catch {
      continue;
    }
    if (seenRoots.has(realRoot)) continue;
    seenRoots.add(realRoot);
    scannedRoots.push(realRoot);

    const visitedDirs = new Set<string>();
    const stack: Array<{ dir: string; depth: number }> = [{ dir: realRoot, depth: 0 }];

    while (stack.length > 0 && skills.length < MAX_SCANNED_SKILLS) {
      const cur = stack.pop()!;
      let curReal: string;
      try {
        curReal = resolveRealPathSafe(cur.dir);
      } catch {
        continue;
      }
      if (visitedDirs.has(curReal)) continue;
      visitedDirs.add(curReal);

      const skillFilePath = path.join(curReal, "SKILL.md");
      if (fs.existsSync(skillFilePath)) {
        try {
          const st = fs.statSync(skillFilePath);
          if (st.isFile() && st.size <= MAX_SKILL_READ_BYTES) {
            const buf = fs.readFileSync(skillFilePath);
            if (!buf.subarray(0, 8192).includes(0)) {
              const { name, description } = parseSkillMarkdown(
                buf.toString("utf8"),
                path.basename(cur.dir)
              );
              const key = name.toLowerCase();
              if (name && !seenSkillNames.has(key)) {
                seenSkillNames.add(key);
                skills.push({
                  name,
                  description,
                  source: spec.source,
                  rootPath: realRoot,
                  skillDir: curReal,
                  skillFile: skillFilePath
                });
              }
            }
            continue;
          }
        } catch {
          // ignore unreadable SKILL.md
        }
      }

      if (cur.depth >= MAX_SKILL_DEPTH) continue;

      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(curReal, { withFileTypes: true });
      } catch {
        continue;
      }
      const subdirs: Array<{ dir: string; depth: number }> = [];
      for (const ent of entries) {
        if (IGNORED_SKILL_DIRS.has(ent.name)) continue;
        const fullChild = path.join(curReal, ent.name);
        try {
          if (fs.statSync(fullChild).isDirectory()) {
            subdirs.push({ dir: fullChild, depth: cur.depth + 1 });
          }
        } catch {
          // ignore broken symlinks
        }
      }
      for (let i = subdirs.length - 1; i >= 0; i--) {
        stack.push(subdirs[i]!);
      }
    }
  }

  skills.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  return { skills, scannedRoots };
}

export function readSkillFile(
  name: string,
  skillDir: string,
  relFile = "SKILL.md"
): { name: string; file: string; path: string; content: string; sizeBytes: number } {
  if (!skillDir || !skillDir.trim()) {
    throw new Error("missing skillDir");
  }
  const realSkillDir = resolveRealPathSafe(skillDir);
  const targetRel = relFile.trim() || "SKILL.md";
  if (path.isAbsolute(targetRel)) {
    throw new Error(
      `Access denied: skill file path '${targetRel}' must be relative to the skill directory`
    );
  }
  const candidate = path.join(realSkillDir, targetRel);
  const realTarget = resolveRealPathSafe(candidate);
  if (!isInsideRoot(realTarget, realSkillDir)) {
    throw new Error(`Access denied: '${targetRel}' escapes skill directory boundary`);
  }
  const st = fs.statSync(realTarget);
  if (st.isDirectory()) {
    throw new Error(`Path '${targetRel}' is a directory`);
  }
  if (st.size > MAX_SKILL_READ_BYTES) {
    throw new Error(
      `Skill file is too large (${st.size} bytes; max ${MAX_SKILL_READ_BYTES} bytes)`
    );
  }
  const buf = fs.readFileSync(realTarget);
  if (buf.subarray(0, 8192).includes(0)) {
    throw new Error(`Skill file '${targetRel}' appears to be binary`);
  }
  const relClean = path.relative(realSkillDir, realTarget).split(path.sep).join("/") || targetRel;
  return {
    name,
    file: relClean,
    path: realTarget,
    content: buf.toString("utf8"),
    sizeBytes: buf.length
  };
}
