import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getConfig, sessionDir, sessionFile } from "../core/config.js";
import { install } from "../install.js";

test("getConfig keeps computed paths and honors environment overrides", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fm-config-"));
  const names = ["HOME", "WORKSPACE"] as const;
  const previous = Object.fromEntries(
    names.map((name) => [`FONS_MNEMOSYNE_${name}`, process.env[`FONS_MNEMOSYNE_${name}`]]),
  );
  for (const name of Object.keys(previous)) delete process.env[name];
  try {
    const config = getConfig({ workspaceRoot: root, dataRoot: undefined });
    assert.equal(config.dataRoot, path.join(root, ".fons-mnemosyne"));
    assert.equal(config.paths.sessions, path.join(config.dataRoot, "sessions"));
    assert.equal(config.paths.core, path.join(config.dataRoot, "core"));
    assert.match(config.workspaceId, /^ws_[a-f0-9]{12}$/);

    const custom = path.join(root, "custom-memory");
    const customConfig = getConfig({ workspaceRoot: root, dataRoot: custom });
    assert.equal(customConfig.dataRoot, custom);
    assert.equal(customConfig.paths.sessions, path.join(custom, "sessions"));
    assert.equal(customConfig.segmentProactiveTokens, 8000);
    assert.equal(customConfig.segmentProactiveEvents, 40);

    process.env.FONS_MNEMOSYNE_WORKSPACE = root;
    process.env.FONS_MNEMOSYNE_HOME = custom;
    assert.equal(getConfig().workspaceRoot, root);
    assert.equal(getConfig().dataRoot, custom);
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("session paths accept safe names and reject traversal or invalid names", () => {
  const config = getConfig({
    workspaceRoot: path.resolve("workspace"),
    dataRoot: path.resolve("memory"),
  });
  const sessionId = "ses_Abc-123_x";
  assert.equal(sessionDir(config, sessionId), path.join(config.paths.sessions, sessionId));
  assert.equal(
    sessionFile(config, sessionId, "events.jsonl"),
    path.join(config.paths.sessions, sessionId, "events.jsonl"),
  );

  for (const invalid of [
    "",
    "ses_",
    "session_abc",
    "SES_abc",
    "ses_abc/def",
    "ses_abc\\def",
    "../ses_abc",
    "ses_..",
    "ses_abc.",
    "ses_abc def",
  ]) {
    assert.throws(() => sessionDir(config, invalid), /Invalid session id/);
    assert.throws(() => sessionFile(config, invalid, "events.jsonl"), /Invalid session id/);
  }

  for (const invalid of [
    "",
    ".",
    "..",
    "../events.jsonl",
    "..\\events.jsonl",
    "nested/events.jsonl",
    "nested\\events.jsonl",
    "/events.jsonl",
    "C:\\events.jsonl",
    "events jsonl",
  ]) {
    assert.throws(() => sessionFile(config, sessionId, invalid), /Invalid session file name/);
  }
});

test("install uses Fons-Mnemosyne's paths and refreshes the AGENTS block", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fm-install-"));
  const config = getConfig({ workspaceRoot: root, dataRoot: path.join(root, ".fons-mnemosyne") });
  try {
    fs.writeFileSync(
      path.join(root, "AGENTS.md"),
      "# Agent instructions\n\n<!-- fons-mnemosyne:begin -->\n## placeholder\n<!-- fons-mnemosyne:end -->\n",
      "utf8",
    );
    const result = await install(config, { writeConfig: false });
    const agents = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8");
    assert.equal(result.ok, true);
    assert.equal(result.data_root, config.dataRoot);
    assert.equal(fs.existsSync(path.join(root, ".opencode", "plugins", "fons-mnemosyne.js")), true);
    assert.equal(fs.existsSync(path.join(root, ".opencode", "skills", "fons-mnemosyne", "SKILL.md")), true);
    assert.match(agents, /<!-- fons-mnemosyne:begin -->/);
    assert.match(agents, /## Fons-Mnemosyne's/);
    assert.match(agents, /core CLI\/HTTP\/MCP startup[^\n]*fails closed/);
    assert.match(agents, /optional OpenCode adapter fails open/);
    assert.doesNotMatch(agents, /## placeholder/);
    const skill = fs.readFileSync(path.join(root, ".opencode", "skills", "fons-mnemosyne", "SKILL.md"), "utf8");
    assert.match(skill, /core CLI\/HTTP\/MCP startup[^\n]*stops on recovery failure/);
    assert.match(skill, /optional OpenCode adapter fails open/);
    assert.match(skill, /never claim recovery succeeded/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("installed skill and AGENTS block carry proactive triggers and compaction guidance", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fm-install-triggers-"));
  const config = getConfig({ workspaceRoot: root, dataRoot: path.join(root, ".fons-mnemosyne") });
  try {
    await install(config, { writeConfig: false });
    const skill = fs.readFileSync(
      path.join(root, ".opencode", "skills", "fons-mnemosyne", "SKILL.md"),
      "utf8",
    );
    assert.match(skill, /Trigger proactively/);
    assert.match(skill, /接續/);
    assert.match(skill, /繼續上次/);
    assert.match(skill, /Trigger conditions/);
    assert.match(skill, /do not default to zero recall calls/);
    assert.match(skill, /Skip memory entirely only when the request is new and self-contained/);
    assert.match(skill, /Proactive checkpoint and compaction/);
    assert.match(skill, /SEGMENT_PROACTIVE_TOKENS/);
    assert.match(skill, /SEGMENT_PROACTIVE_EVENTS/);
    assert.match(skill, /user-message boundaries and at recorder idle/);
    const agents = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8");
    assert.match(agents, /make one targeted recall/);
    assert.match(agents, /do not stop at zero recall calls/);
    assert.match(agents, /proactive size thresholds: 8000 tokens \/ 40 events/);
    assert.match(agents, /Proactive checkpointing/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("public architecture report does not claim paid-service superiority", () => {
  const report = fs.readFileSync(new URL("../../memory_architecture.html", import.meta.url), "utf8");
  assert.match(report, /<code>not_run<\/code>/);
  assert.match(report, /同條件基準/);
  assert.match(report, /Zep\s*\/\s*Graphiti 與 Dreaming Engine（未來選項，未接入）/);
  assert.match(report, /Letta 的 memory block 是設計參考，目前未接入/);
  assert.doesNotMatch(report, /<strong>核心组件<\/strong>　Zep|達到並超越|實現反超|明顯反超|八到九成|基本打平/);
});

test("benchmark reports carry code identity and auditable per-query evidence", () => {
  type MemoryReport = {
    code: { package_version: string; dist_core_sha256: string };
    per_query_file: string;
    per_query_sha256: string;
    event_map_file: string;
    event_map_sha256: string;
    query_records: number;
    event_map_records: number;
  };
  type EventAudit = {
    repository_id: string;
    fixture_key: string | null;
    event_id: string;
    ts_utc: string;
    payload: unknown;
    payload_sha256: string;
  };
  type QueryAudit = {
    repository_id: string;
    query_id: string;
    query_type: string;
    phase: string;
    markdown_hash: string;
    answer_text: string;
    answer_canary: string | null;
    forbidden_token: string | null;
    forget_key: string | null;
    forgotten_canary: string | null;
    as_of_ts: string | null;
    old_keys: string[];
    current_key: string | null;
    gold_event_ids: string[];
    relevant_keys: string[];
    retrieved_event_ids: string[];
    citations: string[];
    tokens: number;
    has_conflict_marker: boolean;
    recall_at_20?: number | null;
    evidence_precision_at_20?: number;
    answer_canary_found?: boolean | null;
    supported_correct?: boolean;
    contradiction_exposure?: boolean | null;
    abstention_correct?: boolean | null;
    forget_leakage?: boolean | null;
  };
  const readJson = <T,>(url: URL): T => JSON.parse(fs.readFileSync(url, "utf8")) as T;
  const readJsonl = <T,>(url: URL): T[] => fs.readFileSync(url, "utf8")
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line) as T);
  const sha256 = (value: string | Buffer): string => crypto.createHash("sha256").update(value).digest("hex");
  const packageVersion = readJson<{ version: string }>(new URL("../../package.json", import.meta.url)).version;
  const coreRoot = fileURLToPath(new URL("../../dist/core/", import.meta.url));
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.push(full);
    }
  };
  walk(coreRoot);
  files.sort();
  const hash = crypto.createHash("sha256");
  for (const file of files) {
    hash.update(path.relative(coreRoot, file).split(path.sep).join("/"));
    hash.update(fs.readFileSync(file));
  }
  const coreHash = hash.digest("hex");
  const reports = ["latest.json", "latest-natural.json", "latest-documents.json"].map((name) => ({
    name,
    report: readJson<MemoryReport & {
      retrieval?: { recall_at_20: number; per_query_file: string; per_query_sha256: string };
    }>(new URL(`../../benchmarks/${name}`, import.meta.url)),
  }));
  for (const { report } of reports) {
    assert.equal(report.code.package_version, packageVersion);
    assert.equal(report.code.dist_core_sha256, coreHash);
  }

  for (const name of ["latest.json", "latest-natural.json"]) {
    const { report } = reports.find((entry) => entry.name === name)!;
    const queryUrl = new URL(`../../benchmarks/${report.per_query_file}`, import.meta.url);
    const eventUrl = new URL(`../../benchmarks/${report.event_map_file}`, import.meta.url);
    const queryBytes = fs.readFileSync(queryUrl);
    const eventBytes = fs.readFileSync(eventUrl);
    assert.equal(sha256(queryBytes), report.per_query_sha256);
    assert.equal(sha256(eventBytes), report.event_map_sha256);
    const queries = readJsonl<QueryAudit>(queryUrl);
    const events = readJsonl<EventAudit>(eventUrl);
    assert.equal(queries.length, report.query_records);
    assert.equal(events.length, report.event_map_records);
    assert.equal(new Set(events.map((event) => event.event_id)).size, events.length);
    const byId = new Map(events.map((event) => [event.event_id, event]));
    const byFixture = new Map(events
      .filter((event) => event.fixture_key !== null)
      .map((event) => [`${event.repository_id}\u0000${event.fixture_key}`, event]));
    for (const event of events) {
      assert.equal(sha256(JSON.stringify(event.payload)), event.payload_sha256);
    }
    for (const query of queries) {
      const supportText = query.answer_text
        .split(/\r?\n/)
        .filter((line) => !/^\s*(?:-\s*)?Query:/.test(line))
        .join("\n");
      assert.equal(sha256(query.answer_text), query.markdown_hash);
      const retrieved = new Set(query.retrieved_event_ids.slice(0, 20));
      const citedAt20 = new Set(query.citations.filter((id) => retrieved.has(id)));
      const gold = new Set(query.gold_event_ids);
      for (const id of gold) assert.equal(byId.has(id), true);
      if (query.recall_at_20 !== undefined && query.recall_at_20 !== null) {
        const intersection = [...gold].filter((id) => retrieved.has(id)).length;
        assert.equal(query.recall_at_20, gold.size ? intersection / gold.size : null);
      }
      if (query.evidence_precision_at_20 !== undefined) {
        const relevant = new Set(query.relevant_keys
          .map((key) => byFixture.get(`${query.repository_id}\u0000${key}`)?.event_id)
          .filter((id): id is string => Boolean(id)));
        const relevantCited = [...relevant].filter((id) => citedAt20.has(id)).length;
        assert.equal(
          query.evidence_precision_at_20,
          citedAt20.size ? relevantCited / citedAt20.size : 0,
        );
      }
      const canary = query.answer_canary ?? "";
      const citedGold = [...gold].filter((id) =>
        citedAt20.has(id) && JSON.stringify(byId.get(id)?.payload ?? "").includes(canary),
      );
      if (query.answer_canary_found !== undefined && query.answer_canary_found !== null) {
        assert.equal(query.answer_canary_found, supportText.includes(canary));
      }
      if (query.supported_correct !== undefined) {
        assert.equal(
          query.supported_correct,
          gold.size > 0 && Boolean(canary) && supportText.includes(canary) && citedGold.length > 0,
        );
      }
      if (query.phase === "forget") {
        const forgotten = byFixture.get(`${query.repository_id}\u0000${query.forget_key}`);
        assert.equal(Boolean(forgotten), true);
        assert.equal(
          query.forget_leakage,
          supportText.includes(query.forgotten_canary ?? "") ||
            query.retrieved_event_ids.includes(forgotten!.event_id) ||
            query.citations.includes(forgotten!.event_id),
        );
      }
    }
  }

  const documents = reports.find((entry) => entry.name === "latest-documents.json")!.report;
  const documentQueryUrl = new URL(`../../benchmarks/${documents.retrieval!.per_query_file}`, import.meta.url);
  assert.equal(sha256(fs.readFileSync(documentQueryUrl)), documents.retrieval!.per_query_sha256);
  const documentQueries = readJsonl<{ hit: boolean }>(documentQueryUrl);
  assert.equal(documentQueries.length, 100);
  assert.equal(documentQueries.every((record) => record.hit), true);
  assert.equal(
    documents.retrieval!.recall_at_20,
    documentQueries.filter((record) => record.hit).length / documentQueries.length,
  );
});

test("CLI doctor is generic by default and OpenCode checks are explicit", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fm-doctor-cli-"));
  const dataRoot = path.join(root, ".fons-mnemosyne");
  const cli = fileURLToPath(new URL("../cli.js", import.meta.url));
  const env = {
    ...process.env,
    FONS_MNEMOSYNE_WORKSPACE: root,
    FONS_MNEMOSYNE_HOME: dataRoot,
  };
  try {
    assert.equal(spawnSync(process.execPath, [cli, "init"], { cwd: root, env, windowsHide: true }).status, 0);
    const generic = spawnSync(process.execPath, [cli, "doctor", "--json"], {
      cwd: root,
      env,
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(generic.status, 0, generic.stderr);
    const genericReport = JSON.parse(generic.stdout) as { ok: boolean; checks: Array<{ name: string }> };
    assert.equal(genericReport.ok, true);
    assert.equal(genericReport.checks.some((check) => check.name === "install"), false);

    const opencode = spawnSync(process.execPath, [cli, "doctor", "--opencode", "--json"], {
      cwd: root,
      env,
      encoding: "utf8",
      windowsHide: true,
    });
    assert.equal(opencode.status, 2);
    const opencodeReport = JSON.parse(opencode.stdout) as { checks: Array<{ name: string; ok: boolean }> };
    assert.equal(opencodeReport.checks.find((check) => check.name === "install")?.ok, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("CLI emits structured JSON errors in machine mode", () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("../cli.js", import.meta.url)), "unknown", "--json"], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(result.status, 1);
  const error = JSON.parse(result.stderr) as { error: { message: string } };
  assert.match(error.error.message, /Unknown command/);
});

test("CLI status reports an uninitialized workspace without creating it", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fm-status-"));
  const dataRoot = path.join(root, ".fons-mnemosyne");
  try {
    const stdout = execFileSync(
      process.execPath,
      [fileURLToPath(new URL("../cli.js", import.meta.url)), "status", "--json"],
      {
        cwd: root,
        encoding: "utf8",
        env: {
          ...process.env,
          FONS_MNEMOSYNE_WORKSPACE: root,
          FONS_MNEMOSYNE_HOME: dataRoot,
        },
        windowsHide: true,
      },
    );
    const status = JSON.parse(stdout) as { sessions: number; open_sessions: number };
    assert.equal(status.sessions, 0);
    assert.equal(status.open_sessions, 0);
    assert.equal(fs.existsSync(dataRoot), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
