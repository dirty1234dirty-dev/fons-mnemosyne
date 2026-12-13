import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const dshDir = path.join(root, "dsh");
const initScript = path.join(dshDir, "bin", "init.js");
const BEGIN = "<!-- fons-mnemosyne:begin -->";
const END = "<!-- fons-mnemosyne:end -->";

function read(file: string): string {
  return fs.readFileSync(file, "utf8");
}

test("dsh bundle manifest and patch target the Fons-Mnemosyne MCP server", () => {
  const pkg = JSON.parse(read(path.join(dshDir, "package.json")));
  assert.equal(pkg.name, "dsh-fons-mnemosyne");
  assert.equal(pkg.dsh.bundle.patch, "./cordis.patch.yml");
  assert.equal(pkg.bin["dsh-fons-mnemosyne"], "./bin/init.js");
  assert.match(pkg.engines.dsh, />=0\.2\.0/);
  assert.ok(pkg.files.includes("cordis.patch.yml"));

  const patch = read(path.join(dshDir, "cordis.patch.yml"));
  assert.match(patch, /@deepseek-ai\/dsh-mcp-client/);
  assert.match(patch, /serverName: fons_mnemosyne/);
  assert.match(patch, /command: npx/);
  assert.match(patch, /fons-mnemosyne@0\.6\.0/);
  assert.match(patch, /FONS_MNEMOSYNE_WORKSPACE: !!js process\.cwd\(\)/);

  const corePkg = JSON.parse(read(path.join(root, "package.json")));
  assert.equal(corePkg.bin["fons-mnemosyne-mcp"], "./dist/mcp.js");
  const mcpEntry = path.join(root, "dist", "mcp.js");
  assert.ok(fs.existsSync(mcpEntry), "dist/mcp.js must exist after build");
  assert.equal(read(mcpEntry).split("\n")[0], "#!/usr/bin/env node");
});

test("dsh init writes an idempotent AGENTS.md guidance block", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "fons-dsh-"));
  try {
    const agentsFile = path.join(workspace, "AGENTS.md");
    fs.writeFileSync(agentsFile, "# Project notes\n\nKeep me.\n");

    execFileSync(process.execPath, [initScript, workspace], { encoding: "utf8" });
    execFileSync(process.execPath, [initScript, workspace], { encoding: "utf8" });

    const agents = read(agentsFile);
    assert.ok(agents.startsWith("# Project notes"));
    assert.equal(agents.split(BEGIN).length - 1, 1);
    assert.equal(agents.split(END).length - 1, 1);
    assert.match(agents, /mcp__fons_mnemosyne__fons_mnemosyne_checkpoint/);
    assert.match(agents, /mcp__fons_mnemosyne__fons_mnemosyne_session_close/);
    assert.match(agents, /MCP-only/);
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test("dsh init --print-patch prints the mcp-client row", () => {
  const output = execFileSync(process.execPath, [initScript, "--print-patch"], {
    encoding: "utf8",
  });
  assert.match(output, /- insert:/);
  assert.match(output, /name: '@deepseek-ai\/dsh-mcp-client'/);
  assert.match(output, /serverName: fons_mnemosyne/);
});
