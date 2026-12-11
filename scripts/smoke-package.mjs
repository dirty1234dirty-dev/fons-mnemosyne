import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fons-mnemosyne-package-smoke-"));
const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error("Run the package smoke through npm so npm_execpath is available");
const npmArgs = (args) => [npmCli, ...args];

try {
  const packOutput = execFileSync(
    process.execPath,
    npmArgs(["pack", "--json", "--ignore-scripts", "--pack-destination", tempRoot]),
    { cwd: projectRoot, encoding: "utf8", windowsHide: true },
  );
  const [packed] = JSON.parse(packOutput);
  assert.ok(packed?.filename, "npm pack did not return a tarball filename");
  assert.ok(packed.files.some((entry) => entry.path === "dist/core/index.js"));
  assert.ok(packed.files.some((entry) => entry.path === "dist/core/index.d.ts"));
  for (const required of [
    "benchmarks/latest.json",
    "benchmarks/latest.queries.jsonl",
    "benchmarks/latest.events.jsonl",
    "benchmarks/latest-natural.json",
    "benchmarks/latest-natural.queries.jsonl",
    "benchmarks/latest-natural.events.jsonl",
    "benchmarks/latest-documents.json",
    "benchmarks/latest-documents.queries.jsonl",
    "benchmarks/latest-memories.json",
    "docs/ARCHITECTURE.md",
    "docs/ROADMAP.md",
    "prompts/system-contract.md",
    "LICENSE",
    "NOTICE",
  ]) {
    assert.ok(packed.files.some((entry) => entry.path === required), `missing packaged asset: ${required}`);
  }
  assert.equal(packed.files.some((entry) => entry.path.startsWith("dist/tests/")), false);
  assert.equal(packed.files.some((entry) => entry.path.startsWith(".fons-mnemosyne/")), false);

  const tarball = path.join(tempRoot, packed.filename);
  const consumerRoot = path.join(tempRoot, "consumer");
  fs.mkdirSync(consumerRoot);
  fs.writeFileSync(path.join(consumerRoot, "package.json"), JSON.stringify({
    name: "fons-mnemosyne-package-smoke-consumer",
    private: true,
    type: "module",
  }, null, 2) + "\n", "utf8");
  execFileSync(
    process.execPath,
    npmArgs(["install", tarball, "--ignore-scripts", "--no-audit", "--no-fund", "--package-lock=false"]),
    { cwd: consumerRoot, encoding: "utf8", windowsHide: true },
  );

  fs.writeFileSync(path.join(consumerRoot, "smoke.mjs"), `
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  applyForget,
  buildContext,
  confirmAdaptation,
  ensureWorkspace,
  getAdaptationStatus,
  getConfig,
  proposeAdaptation,
  restoreForget,
  startSession,
} from "fons-mnemosyne";
import { createMcpServer } from "fons-mnemosyne/mcp";
import { startHttpServer } from "fons-mnemosyne/server";
import { FonsMnemosyneClient } from "fons-mnemosyne/client";

const subpaths = [
  "fons-mnemosyne/types",
  "fons-mnemosyne/mcp",
  "fons-mnemosyne/plugin",
  "fons-mnemosyne/recorder",
  "fons-mnemosyne/adapters",
  "fons-mnemosyne/memory",
  "fons-mnemosyne/opencode",
  "fons-mnemosyne/server",
  "fons-mnemosyne/client",
];
for (const subpath of subpaths) await import(subpath);

const root = path.join(process.cwd(), "workspace");
const config = getConfig({ workspaceRoot: root, dataRoot: path.join(root, ".fons-mnemosyne"), fsync: false });
ensureWorkspace(config);
const ledger = startSession(config, { title: "Packed package smoke" });
const source = ledger.append("user.message", { text: "Please keep packed-package replies concise." });
assert.ok(source);
const candidate = proposeAdaptation(config, {
  kind: "response_style",
  value: "Keep packed-package replies concise.",
  reason: "The user explicitly requested concise replies.",
  source_event_id: source.event_id,
});
assert.equal(candidate.status, "pending");
assert.equal(getAdaptationStatus(config).status, "pending");
confirmAdaptation(config, candidate.id, { confirm: true });
assert.equal(getAdaptationStatus(config).status, "active");
assert.match(buildContext(config, "", { ensurePages: false }).markdown, /Keep packed-package replies concise/);
const forgotten = applyForget(config, source.ts_utc, source.ts_utc, { dryRun: false });
assert.equal(getAdaptationStatus(config).status, "idle");
restoreForget(config, forgotten.manifest.id);
assert.equal(getAdaptationStatus(config).status, "active");
const server = createMcpServer(() => config);
await server.close();
const token = "package-smoke-token-123456";
const httpServer = await startHttpServer(config, { token, port: 0 });
try {
  const client = new FonsMnemosyneClient({ baseUrl: \`http://127.0.0.1:\${httpServer.port}\`, token });
  assert.equal((await client.health()).ok, true);
  assert.equal((await client.status()).sessions.open, 1);
  assert.equal((await client.adaptationStatus()).status, "active");
} finally {
  await httpServer.close();
}
assert.equal(fs.existsSync(path.join(config.paths.sessions, ledger.meta.id, "events.jsonl")), true);
console.log(JSON.stringify({ import: "ok", subpaths: "ok", adaptation: "ok", forget_restore: "ok", mcp: "ok", http: "ok", sdk: "ok" }));
`, "utf8");
  const smokeOutput = execFileSync(process.execPath, ["smoke.mjs"], {
    cwd: consumerRoot,
    encoding: "utf8",
    windowsHide: true,
  });
  const cliPath = path.join(consumerRoot, "node_modules", "fons-mnemosyne", "dist", "cli.js");
  const cliHelp = execFileSync(process.execPath, [cliPath, "--help"], {
    cwd: consumerRoot,
    encoding: "utf8",
    windowsHide: true,
  });
  assert.match(cliHelp, /fons-mnemosyne/i);
  const installed = JSON.parse(fs.readFileSync(
    path.join(consumerRoot, "node_modules", "fons-mnemosyne", "package.json"),
    "utf8",
  ));
  console.log(JSON.stringify({
    package: installed.name,
    version: installed.version,
    packed_files: packed.files.length,
    tarball_bytes: fs.statSync(tarball).size,
    consumer: JSON.parse(smokeOutput),
    cli: "ok",
  }, null, 2));
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}
