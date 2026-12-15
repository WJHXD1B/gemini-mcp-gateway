import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const CLIENT_DIR = path.resolve(import.meta.dirname, "..");
const DIST_DIR = path.join(CLIENT_DIR, "dist");
const BUNDLE_PATH = path.join(DIST_DIR, "gemini-mcp.cjs");
const SEA_CONFIG_PATH = path.join(DIST_DIR, "sea-config.json");
const SEA_BLOB_PATH = path.join(DIST_DIR, "sea-prep.blob");
const BIN_NAME = process.platform === "win32" ? "gemini-mcp.exe" : "gemini-mcp";
const OUTPUT_BIN = path.join(DIST_DIR, BIN_NAME);

console.log("[build-binary] Bundling single-file CJS...");
execFileSync(
  "npx",
  [
    "esbuild",
    path.join(CLIENT_DIR, "src/index.ts"),
    "--bundle",
    "--platform=node",
    "--target=node22",
    "--format=cjs",
    "--external:bufferutil",
    "--external:utf-8-validate",
    `--outfile=${BUNDLE_PATH}`
  ],
  { cwd: CLIENT_DIR, stdio: "inherit" }
);
fs.chmodSync(BUNDLE_PATH, 0o755);

console.log("[build-binary] Generating Node.js SEA blob...");
fs.writeFileSync(
  SEA_CONFIG_PATH,
  JSON.stringify(
    {
      main: BUNDLE_PATH,
      output: SEA_BLOB_PATH,
      disableExperimentalSEAWarning: true
    },
    null,
    2
  )
);

execFileSync(process.execPath, ["--experimental-sea-config", SEA_CONFIG_PATH], {
  cwd: CLIENT_DIR,
  stdio: "inherit"
});

console.log(`[build-binary] Copying Node runtime -> ${OUTPUT_BIN}...`);
fs.copyFileSync(process.execPath, OUTPUT_BIN);
if (process.platform !== "win32") {
  fs.chmodSync(OUTPUT_BIN, 0o755);
}

if (process.platform === "darwin") {
  execFileSync("codesign", ["--remove-signature", OUTPUT_BIN], { stdio: "inherit" });
}

console.log("[build-binary] Injecting SEA blob with postject...");
const postjectArgs = [
  "postject",
  OUTPUT_BIN,
  "NODE_SEA_BLOB",
  SEA_BLOB_PATH,
  "--sentinel-fuse",
  "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2"
];
if (process.platform === "darwin") {
  postjectArgs.push("--macho-segment-name", "NODE_SEA");
}
execFileSync("npx", postjectArgs, { cwd: CLIENT_DIR, stdio: "inherit" });

if (process.platform === "darwin") {
  execFileSync("codesign", ["--sign", "-", OUTPUT_BIN], { stdio: "inherit" });
}

fs.rmSync(SEA_CONFIG_PATH, { force: true });
fs.rmSync(SEA_BLOB_PATH, { force: true });

const sizeMb = (fs.statSync(OUTPUT_BIN).size / (1024 * 1024)).toFixed(1);
console.log(`\n[build-binary] Built standalone native binary: ${OUTPUT_BIN} (${sizeMb} MB)`);
