#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BEGIN = "<!-- fons-mnemosyne:begin -->";
const END = "<!-- fons-mnemosyne:end -->";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(HERE, "..");

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(`dsh-fons-mnemosyne — DeepSeek Harness bundle for Fons-Mnemosyne's

Usage:
  dsh-fons-mnemosyne [workspace]             Write the AGENTS.md guidance block
  dsh-fons-mnemosyne [workspace] --print-patch   Print the MCP patch for manual use

The workspace defaults to the current directory. The bundle's cordis.patch.yml
mounts the fons-mnemosyne-mcp stdio server and starts it through npx, which
downloads fons-mnemosyne@0.6.0 on first use. A global install is optional:
  npm install --global fons-mnemosyne`);
  process.exit(0);
}

const printPatch = args.includes("--print-patch");
const positional = args.filter((a) => !a.startsWith("-"));
if (positional.length > 1) {
  console.error("Expected at most one workspace path.");
  process.exit(2);
}
const workspace = path.resolve(positional[0] ?? process.cwd());

if (printPatch) {
  console.log(fs.readFileSync(path.join(PKG_ROOT, "cordis.patch.yml"), "utf8"));
  console.log(`# Merge the insert above into:
#   $DSH_HOME/profiles/<profile>/cordis.patch.yml   (or $DSH_HOME/cordis.patch.yml)
# Keep existing rows and ids; the bundle route (dsh plugin add) does this for you.`);
  process.exit(0);
}

const template = fs.readFileSync(path.join(PKG_ROOT, "AGENTS.md"), "utf8").trim();
const agentsFile = path.join(workspace, "AGENTS.md");
const existing = fs.existsSync(agentsFile) ? fs.readFileSync(agentsFile, "utf8") : "";
const block = new RegExp(`${escapeRe(BEGIN)}[\\s\\S]*?${escapeRe(END)}`);

let next;
if (block.test(existing)) {
  next = existing.replace(block, template);
} else if (existing.trim()) {
  next = `${existing.trimEnd()}\n\n${template}\n`;
} else {
  next = `# Agent instructions\n\n${template}\n`;
}
fs.writeFileSync(agentsFile, next);

const npxBin = findOnPath("npx");
console.log(`Updated ${agentsFile}`);
if (npxBin) {
  console.log(`The MCP server starts through npx (${npxBin}).`);
  console.log("First start downloads fons-mnemosyne@0.6.0; later starts use the npm cache.");
} else {
  console.log("Warning: npx is not on PATH.");
  console.log("  Install Node.js with npm, or run: npm install --global fons-mnemosyne");
  console.log("  Global installs still work with the fons-mnemosyne-mcp fallback in dsh/README.md.");
}
console.log("Next: dsh plugin --profile <profile> add dsh-fons-mnemosyne, then restart dsh.");

function escapeRe(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findOnPath(name) {
  const exts = process.platform === "win32" ? [".cmd", ".exe", ""] : [""];
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // not here
      }
    }
  }
  return null;
}
