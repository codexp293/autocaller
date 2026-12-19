// Builds the Chrome release package, dist/Speaking-Frog-<version>-Windows-Setup.zip.
//
// chrome/ is laid out exactly like the package, so this copies it as-is plus the
// prerequisites (kept out of source control in chrome/prerequisites/):
//   - the Node.js installer named in "Install Speaking Frog.bat"  -> prerequisites/
//   - VBCABLE_Driver_Pack46.zip                                    -> package root
//
// Usage: npm run package:chrome [-- --force] [-- --out <folder>]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const chrome = path.join(root, "chrome");
const prerequisites = path.join(chrome, "prerequisites");
const args = process.argv.slice(2);
const force = args.includes("--force");
const outIndex = args.indexOf("--out");
const outDir = outIndex >= 0 ? path.resolve(args[outIndex + 1]) : path.join(root, "dist");

const PACKAGE_FILES = [
  "Install Speaking Frog.bat",
  "Install Speaking Frog Audio.cmd",
  "Start Frog Tabs.cmd",
  "START HERE.txt",
  "Separate profiles.txt",
];
const VBCABLE = "VBCABLE_Driver_Pack46.zip";

function fail(message) {
  console.error(message);
  process.exit(1);
}

const version = JSON.parse(fs.readFileSync(path.join(chrome, "frog-caller-chrome", "manifest.json"), "utf8")).version;
const name = `Speaking-Frog-${version}-Windows-Setup`;
const target = path.join(outDir, `${name}.zip`);
if (fs.existsSync(target) && !force) {
  fail(`${path.relative(root, target)} already exists. Bump the version in chrome/frog-caller-chrome/manifest.json, or pass --force to replace it.`);
}

// The installer names the exact Node.js MSI it expects; package that one.
const installer = fs.readFileSync(path.join(chrome, "Install Speaking Frog.bat"), "utf8");
const msi = /prerequisites\\([^"\\]+\.msi)/.exec(installer)?.[1];
if (!msi) fail("Could not find the Node.js installer name in Install Speaking Frog.bat.");
for (const file of [msi, VBCABLE]) {
  if (!fs.existsSync(path.join(prerequisites, file))) {
    fail(`Missing chrome/prerequisites/${file}. Copy it there from a previous release package.`);
  }
}

const stage = fs.mkdtempSync(path.join(os.tmpdir(), "frog-package-"));
try {
  for (const folder of ["frog-caller-chrome", "windows-audio"]) {
    fs.cpSync(path.join(chrome, folder), path.join(stage, folder), { recursive: true });
  }
  for (const file of PACKAGE_FILES) fs.copyFileSync(path.join(chrome, file), path.join(stage, file));
  fs.mkdirSync(path.join(stage, "prerequisites"));
  fs.copyFileSync(path.join(prerequisites, msi), path.join(stage, "prerequisites", msi));
  fs.copyFileSync(path.join(prerequisites, VBCABLE), path.join(stage, VBCABLE));

  fs.mkdirSync(outDir, { recursive: true });
  fs.rmSync(target, { force: true });
  // Entries are added one by one with "/" separators. Compress-Archive and
  // ZipFile.CreateFromDirectory on Windows PowerShell 5.1 write "\", which some unzip tools mishandle.
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem",
    "$stage = (Resolve-Path -LiteralPath $env:FROG_STAGE).Path.TrimEnd('\\') + '\\'",
    "$zip = [IO.Compression.ZipFile]::Open($env:FROG_TARGET, 'Create')",
    "try {",
    "  Get-ChildItem -LiteralPath $stage -Recurse -File | ForEach-Object {",
    "    $entry = $_.FullName.Substring($stage.Length).Replace('\\', '/')",
    "    [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $entry, 'Optimal')",
    "  }",
    "} finally { $zip.Dispose() }",
  ].join("\n");
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...process.env, FROG_STAGE: stage, FROG_TARGET: target },
    stdio: "inherit",
  });
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
console.log(`Built ${path.relative(root, target) || target}`);
