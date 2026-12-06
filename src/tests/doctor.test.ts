import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { sessionFile } from "../core/config.js";
import { runDoctor } from "../core/doctor.js";
import { ensurePagesForSession, loadAllPages } from "../core/pages.js";
import { listSessions, startSession } from "../core/sessions.js";
import { makeWorkspace } from "./helpers.js";

test("doctor treats OpenCode as an optional integration", () => {
  const ws = makeWorkspace("fons-mnemosyne-doctor-generic-");
  try {
    const generic = runDoctor(ws.config);
    assert.equal(generic.ok, true, generic.issues.join("; "));
    assert.equal(generic.checks.some((check) => check.name === "install"), false);

    const opencode = runDoctor(ws.config, { integration: "opencode" });
    assert.equal(opencode.ok, false);
    assert.equal(opencode.checks.find((check) => check.name === "install")?.ok, false);
  } finally {
    ws.cleanup();
  }
});

test("doctor fails closed when the session store cannot be read", () => {
  const ws = makeWorkspace("fons-mnemosyne-doctor-session-store-");
  try {
    fs.rmSync(ws.config.paths.sessions, { recursive: true, force: true });
    fs.writeFileSync(ws.config.paths.sessions, "not a directory\n", "utf8");

    assert.throws(() => listSessions(ws.config), /ENOTDIR|not a directory/i);
    const report = runDoctor(ws.config);
    assert.equal(report.ok, false);
    assert.equal(report.checks.find((check) => check.name === "session_store")?.ok, false);
  } finally {
    ws.cleanup();
  }
});

test("doctor fails closed when the snapshot index cannot be read", () => {
  const ws = makeWorkspace("fons-mnemosyne-doctor-snapshot-io-");
  try {
    fs.rmSync(path.join(ws.config.paths.snapshots, "index.jsonl"), { force: true });
    fs.mkdirSync(path.join(ws.config.paths.snapshots, "index.jsonl"));
    const report = runDoctor(ws.config);
    assert.equal(report.ok, false);
    assert.equal(report.checks.find((check) => check.name === "code_history")?.ok, false);
  } finally {
    ws.cleanup();
  }
});

test("doctor surfaces malformed session entries instead of reporting an empty store", () => {
  const ws = makeWorkspace("fons-mnemosyne-doctor-session-entry-");
  try {
    fs.writeFileSync(path.join(ws.config.paths.sessions, "ses_broken"), "not a directory\n", "utf8");
    assert.deepEqual(listSessions(ws.config), []);
    const report = runDoctor(ws.config);
    assert.equal(report.ok, false);
    assert.equal(report.checks.find((check) => check.name === "ledger")?.ok, false);
    assert.match(report.issues.join("; "), /ses_broken|not a directory/);
  } finally {
    ws.cleanup();
  }
});

test("invalid session metadata is isolated from runtime page reads", () => {
  const ws = makeWorkspace("fons-mnemosyne-doctor-session-meta-");
  try {
    const good = startSession(ws.config, { title: "Good session" });
    good.append("note", { text: "good-session-canary" });
    ensurePagesForSession(ws.config, good.meta);
    const badDir = path.join(ws.config.paths.sessions, "ses_bad");
    fs.mkdirSync(badDir);
    fs.writeFileSync(
      path.join(badDir, "meta.json"),
      JSON.stringify({ ...good.meta, id: "../escape" }) + "\n",
      "utf8",
    );

    assert.deepEqual(listSessions(ws.config).map((session) => session.id), [good.meta.id]);
    assert.ok(loadAllPages(ws.config, { ensure: false }).some((page) => page.text.includes("good-session-canary")));
    const report = runDoctor(ws.config);
    assert.equal(report.ok, false);
    assert.match(report.issues.join("; "), /ses_bad|metadata id/);
  } finally {
    ws.cleanup();
  }
});

test("doctor verification never repairs or rewrites evidence", () => {
  const ws = makeWorkspace("fons-mnemosyne-doctor-readonly-");
  try {
    const ledger = startSession(ws.config, { title: "Doctor read-only" });
    ledger.append("user.message", { text: "doctor-readonly-canary" });
    const metaFile = sessionFile(ws.config, ledger.meta.id, "meta.json");
    const eventsFile = sessionFile(ws.config, ledger.meta.id, "events.jsonl");
    const compactMeta = JSON.stringify(JSON.parse(fs.readFileSync(metaFile, "utf8")));
    fs.writeFileSync(metaFile, compactMeta, "utf8");
    const eventsBefore = fs.readFileSync(eventsFile, "utf8");

    const report = runDoctor(ws.config);
    assert.equal(report.checks.find((check) => check.name === "ledger")?.ok, true);
    assert.equal(fs.readFileSync(metaFile, "utf8"), compactMeta);
    assert.equal(fs.readFileSync(eventsFile, "utf8"), eventsBefore);

    const torn = eventsBefore + '{"torn":';
    fs.writeFileSync(eventsFile, torn, "utf8");
    const broken = runDoctor(ws.config);
    const ledgerCheck = broken.checks.find((check) => check.name === "ledger");
    assert.equal(ledgerCheck?.ok, false);
    assert.match(ledgerCheck?.detail ?? "", /invalid JSON|trailing newline/);
    assert.equal(fs.readFileSync(eventsFile, "utf8"), torn);
  } finally {
    ws.cleanup();
  }
});
test("doctor reports tampered page caches without rewriting them", () => {
  const ws = makeWorkspace("fons-mnemosyne-doctor-pages-");
  try {
    const ledger = startSession(ws.config, { title: "Doctor pages" });
    ledger.append("user.message", { text: "doctor-page-checksum-canary" });
    ensurePagesForSession(ws.config, ledger.meta, { force: true });
    const pagesFile = sessionFile(ws.config, ledger.meta.id, "pages.jsonl");
    const tampered = fs.readFileSync(pagesFile, "utf8").replace(
      /"title":"[^"]*"/,
      '"title":"forged-page-title"',
    );
    fs.writeFileSync(pagesFile, tampered, "utf8");
    const before = fs.readFileSync(pagesFile, "utf8");

    const report = runDoctor(ws.config);
    const pagesCheck = report.checks.find((check) => check.name === "pages");
    assert.equal(pagesCheck?.ok, false);
    assert.match(pagesCheck?.detail ?? "", /invalid/);
    assert.equal(fs.readFileSync(pagesFile, "utf8"), before);

    const rebuilt = loadAllPages(ws.config, { ensure: true, sessionId: ledger.meta.id });
    assert.ok(rebuilt.length > 0);
    assert.ok(rebuilt.every((page) => page.title !== "forged-page-title"));
  } finally {
    ws.cleanup();
  }
});





test("doctor handles null event/page tails and a stale meta tip", () => {
  const ws = makeWorkspace("fons-mnemosyne-doctor-tails-");
  try {
    const ledger = startSession(ws.config, { title: "Doctor tails" });
    ledger.append("user.message", { text: "doctor-tail-canary" });
    const eventsFile = sessionFile(ws.config, ledger.meta.id, "events.jsonl");
    const pagesFile = sessionFile(ws.config, ledger.meta.id, "pages.jsonl");
    const validEvents = fs.readFileSync(eventsFile, "utf8");
    fs.appendFileSync(eventsFile, "null\n", "utf8");
    fs.appendFileSync(pagesFile, "null\n", "utf8");

    const report = runDoctor(ws.config);
    assert.equal(report.checks.find((check) => check.name === "ledger")?.ok, false);
    assert.equal(report.checks.find((check) => check.name === "pages")?.ok, false);

    fs.writeFileSync(eventsFile, validEvents, "utf8");
    fs.rmSync(pagesFile, { force: true });
    const metaFile = sessionFile(ws.config, ledger.meta.id, "meta.json");
    const meta = JSON.parse(fs.readFileSync(metaFile, "utf8")) as Record<string, unknown>;
    const stale = { ...meta, last_hash: "0".repeat(64) };
    fs.writeFileSync(metaFile, JSON.stringify(stale, null, 2) + "\n", "utf8");
    const tampered = runDoctor(ws.config);
    assert.equal(tampered.checks.find((check) => check.name === "ledger")?.ok, false);
  } finally {
    ws.cleanup();
  }
});
