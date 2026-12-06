import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { sessionFile } from "../core/config.js";
import {
  buildEvidenceBundle,
  expandQuery,
  verifyEvidenceClaims,
} from "../core/evidence.js";
import { startSession } from "../core/sessions.js";
import { applyForget } from "../core/tombstones.js";
import { excludedEventIds } from "../core/visibility.js";
import { makeWorkspace } from "./helpers.js";

test("evidence context is bounded, cited, and rejects unsupported claims", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-");
  try {
    const ledger = startSession(ws.config, { title: "Evidence context" });
    const decision = ledger.append("user.message", {
      text: "Decision: use SQLite for durable storage in src/db.ts.",
    });
    const detail = ledger.append("assistant.message", {
      text: "SQLite uses WAL mode and migration tests in src/db.test.ts.",
    });
    const bundle = buildEvidenceBundle(ws.config, "SQLite storage", {
      budget: 700,
      limit: 10,
    });

    assert.ok(decision && detail);
    assert.ok(bundle.tokens <= bundle.budget);
    assert.ok(bundle.citations.includes(decision.event_id));
    assert.match(bundle.markdown, /Source: `evt_/);
    assert.match(bundle.markdown, /SQLite/);
    const verified = verifyEvidenceClaims(bundle, [
      "SQLite uses WAL mode",
      "PostgreSQL is the production database",
    ]);
    assert.equal(verified[0].supported, true);
    assert.equal(verified[1].supported, false);
    assert.ok(verified[1].missing_terms.includes("postgresql"));
  } finally {
    ws.cleanup();
  }
});

test("evidence context exposes current and historical decisions for explicit updates", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-conflict-");
  try {
    const ledger = startSession(ws.config, { title: "Evidence conflict" });
    const oldDecision = ledger.append("user.message", {
      text: "Decision: use filesystem storage for the application cache.",
    });
    const newDecision = ledger.append("user.message", {
      text: "Decision: switch from filesystem storage to SQLite for the application cache.",
    });
    const bundle = buildEvidenceBundle(ws.config, "current application cache storage", {
      budget: 900,
      limit: 10,
    });

    assert.ok(oldDecision && newDecision);
    assert.equal(bundle.conflicts.length, 1);
    assert.equal(bundle.conflicts[0].current_event_id, newDecision.event_id);
    assert.ok(bundle.conflicts[0].historical_event_ids.includes(oldDecision.event_id));
    assert.match(bundle.markdown, /Current/);
    assert.match(bundle.markdown, /Historical/);
    assert.ok(bundle.citations.includes(oldDecision.event_id));
    assert.ok(bundle.citations.includes(newDecision.event_id));
  } finally {
    ws.cleanup();
  }
});

test("negated update commands do not retire the current decision", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-negated-update-");
  try {
    const ledger = startSession(ws.config, { title: "Negated update" });
    const current = ledger.append("user.message", {
      text: "Decision: use SQLite for the application cache in src/cache.ts.",
    });
    ledger.append("user.message", {
      text: "Decision: do not switch from SQLite to PostgreSQL for the application cache in src/cache.ts.",
    });

    const bundle = buildEvidenceBundle(ws.config, "current src/cache.ts cache storage", {
      budget: 1200,
      limit: 10,
    });
    assert.equal(bundle.conflicts.length, 0);
    assert.equal(
      verifyEvidenceClaims(bundle, ["use SQLite for the application cache in src/cache.ts"])[0]
        .supported,
      true,
    );
    assert.ok(current);
  } finally {
    ws.cleanup();
  }
});

test("evidence conflict analysis keeps decisions and facts beyond page insight caps", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-claim-cap-");
  try {
    const decisions = Array.from(
      { length: 20 },
      (_, index) => `Decision: use dummy-${index} for component ${index} in src/component-${index}.ts.`,
    );
    const facts = Array.from(
      { length: 30 },
      (_, index) => `Component ${index} is stable for module ${index} in src/fact-${index}.ts.`,
    );
    const ledger = startSession(ws.config, { title: "Claim caps" });
    const capped = ledger.append("user.message", {
      text: [
        ...decisions,
        "Decision: use SQLite for durable storage in src/db.ts.",
        ...facts,
        "Deployment storage is SQLite for src/deploy.ts.",
      ].join("\n"),
    });
    const update = ledger.append("user.message", {
      text: "Decision: switch from SQLite to PostgreSQL for durable storage in src/db.ts.",
    });
    const deployUpdate = ledger.append("user.message", {
      text: "Deployment storage is PostgreSQL for src/deploy.ts instead of SQLite.",
    });
    assert.ok(capped && update && deployUpdate);

    const dbBundle = buildEvidenceBundle(ws.config, "SQLite durable storage src/db.ts", {
      budget: 1200,
      limit: 10,
    });
    assert.ok(
      dbBundle.conflicts.some((conflict) => conflict.historical_event_ids.includes(capped.event_id)),
    );
    assert.equal(
      verifyEvidenceClaims(dbBundle, ["use SQLite for durable storage in src/db.ts"])[0].supported,
      false,
    );

    const deployBundle = buildEvidenceBundle(ws.config, "deployment storage src/deploy.ts", {
      budget: 1200,
      limit: 10,
    });
    assert.ok(
      deployBundle.conflicts.some((conflict) =>
        conflict.historical_event_ids.includes(capped.event_id),
      ),
    );
    assert.equal(
      verifyEvidenceClaims(deployBundle, ["Deployment storage is SQLite for src/deploy.ts"])[0]
        .supported,
      false,
    );
  } finally {
    ws.cleanup();
  }
});

test("dedupe selectors help retrieval but never support a factual claim", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-dedupe-");
  try {
    const ledger = startSession(ws.config, { title: "Dedupe selector" });
    const selected = ledger.append(
      "user.message",
      { text: "Unrelated operational note with no storage decision." },
      { dedupeKey: "Decision: frobnicate the quux" },
    );
    assert.ok(selected);

    const bundle = buildEvidenceBundle(ws.config, "frobnicate the quux", {
      budget: 900,
      limit: 10,
    });
    assert.ok(bundle.evidence.some((item) => item.event_id === selected.event_id));
    const verification = verifyEvidenceClaims(bundle, ["frobnicate the quux"]);
    assert.equal(verification[0].supported, false);
  } finally {
    ws.cleanup();
  }
});

test("evidence context cannot cite forgotten events", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-forget-");
  try {
    const ledger = startSession(ws.config, { title: "Evidence forget" });
    const forgotten = ledger.append("user.message", {
      text: "Decision: use forgotten-evidence-canary as the cache backend.",
    });
    assert.ok(forgotten);
    applyForget(ws.config, forgotten.ts_utc, forgotten.ts_utc, { dryRun: false });

    const bundle = buildEvidenceBundle(ws.config, "forgotten-evidence-canary", {
      budget: 700,
      limit: 10,
    });
    assert.doesNotMatch(JSON.stringify(bundle.evidence), /forgotten-evidence-canary/);
    assert.equal(bundle.citations.includes(forgotten.event_id), false);
    assert.equal(
      verifyEvidenceClaims(bundle, ["use forgotten-evidence-canary as the cache backend"])[0]
        .supported,
      false,
    );
  } finally {
    ws.cleanup();
  }
});

test("malformed tombstone manifests fail closed instead of exposing forgotten events", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-tombstone-corrupt-");
  try {
    const ledger = startSession(ws.config, { title: "Corrupt tombstone" });
    const forgotten = ledger.append("user.message", {
      text: "Decision: use tombstone-corrupt-canary for storage.",
    });
    assert.ok(forgotten);
    const applied = applyForget(ws.config, forgotten.ts_utc, forgotten.ts_utc, {
      dryRun: false,
    });
    const file = path.join(ws.config.paths.tombstones, `${applied.manifest.id}.json`);
    const invalidManifests = [
      '{"schema":1,',
      JSON.stringify({ ...applied.manifest, event_ids: "not-an-array" }),
      JSON.stringify({ ...applied.manifest, id: "different-id" }),
      JSON.stringify({ ...applied.manifest, impact: "not-an-object" }),
      JSON.stringify({
        ...applied.manifest,
        impact: { ...applied.manifest.impact, events: -1 },
      }),
      JSON.stringify({ ...applied.manifest, status: "restored", restored_at: "not-a-date" }),
      JSON.stringify({
        ...applied.manifest,
        status: "restored",
        restored_at: "2026-02-30T00:00:00.000Z",
      }),
      JSON.stringify({ ...applied.manifest, status: "restored", restored_at: "0" }),
      JSON.stringify({ ...applied.manifest, status: "restored" }),
      JSON.stringify({ ...applied.manifest, reason: 42 }),
      JSON.stringify({ ...applied.manifest, created_at: "0" }),
      JSON.stringify({ ...applied.manifest, created_at: "2026-02-30T00:00:00.000Z" }),
      JSON.stringify({ ...applied.manifest, from: "0" }),
      JSON.stringify({ ...applied.manifest, to: "2026-02-30T00:00:00.000Z" }),
      JSON.stringify({
        ...applied.manifest,
        from: "2026-11-29T00:00:00.000Z",
        to: "2026-11-28T00:00:00.000Z",
      }),
      JSON.stringify({ ...applied.manifest, event_ids: [] }),
      JSON.stringify({ ...applied.manifest, session_ids: [] }),
      JSON.stringify({ ...applied.manifest, page_ids: [] }),
      JSON.stringify({
        ...applied.manifest,
        impact: { ...applied.manifest.impact, event_ids: [] },
      }),
      JSON.stringify({
        ...applied.manifest,
        impact: { ...applied.manifest.impact, events: 2 },
      }),
      JSON.stringify({
        ...applied.manifest,
        impact: { ...applied.manifest.impact, from: "2026-01-01T00:00:00.000Z" },
      }),
    ];
    for (const raw of invalidManifests) {
      fs.writeFileSync(file, raw, "utf8");
      assert.throws(() => excludedEventIds(ws.config), /Invalid tombstone manifest/);
      assert.throws(
        () => buildEvidenceBundle(ws.config, "tombstone-corrupt-canary"),
        /Invalid tombstone manifest/,
      );
    }
  } finally {
    ws.cleanup();
  }
});

test("tombstone manifests are not ignored by index or uppercase filenames", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-tombstone-filename-");
  try {
    const ledger = startSession(ws.config, { title: "Tombstone filename" });
    const forgotten = ledger.append("user.message", {
      text: "Decision: use tombstone-filename-canary for storage.",
    });
    assert.ok(forgotten);
    const applied = applyForget(ws.config, forgotten.ts_utc, forgotten.ts_utc, {
      dryRun: false,
    });
    const file = path.join(ws.config.paths.tombstones, `${applied.manifest.id}.json`);
    const indexFile = path.join(ws.config.paths.tombstones, "index.json");
    fs.renameSync(file, indexFile);
    assert.throws(() => excludedEventIds(ws.config), /Invalid tombstone manifest/);
    fs.renameSync(indexFile, file);
    fs.writeFileSync(
      indexFile,
      JSON.stringify({ ...applied.manifest, id: "index" }),
      "utf8",
    );
    assert.ok(excludedEventIds(ws.config).has(forgotten.event_id));
    fs.rmSync(indexFile);

    const uppercaseFile = path.join(ws.config.paths.tombstones, `${applied.manifest.id}.JSON`);
    fs.renameSync(file, uppercaseFile);
    assert.throws(() => excludedEventIds(ws.config), /Invalid tombstone manifest/);
  } finally {
    ws.cleanup();
  }
});

test("evidence context skips sessions with broken hash chains", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-chain-");
  try {
    const ledger = startSession(ws.config, { title: "Evidence chain" });
    ledger.append("user.message", { text: "unverified-evidence-canary" });
    const eventsFile = sessionFile(ws.config, ledger.meta.id, "events.jsonl");
    const events = fs
      .readFileSync(eventsFile, "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { hash?: string });
    const last = events[events.length - 1];
    if (last) last.hash = "0".repeat(64);
    const corrupted = events.map((event) => JSON.stringify(event)).join("\n") + "\n";
    fs.writeFileSync(eventsFile, corrupted, "utf8");

    const bundle = buildEvidenceBundle(ws.config, "unverified-evidence-canary");
    assert.ok(bundle.warnings.some((warning) => /unverifiable session/.test(warning)));
    assert.equal(bundle.citations.length, 0);
    assert.doesNotMatch(JSON.stringify(bundle.evidence), /unverified-evidence-canary/);
    assert.equal(fs.readFileSync(eventsFile, "utf8"), corrupted, "verification must not repair evidence input");
  } finally {
    ws.cleanup();
  }
});

test("query expansion preserves original terms and adds conservative code aliases", () => {
  const expanded = expandQuery("auth db cache.ts");
  assert.match(expanded, /auth/);
  assert.match(expanded, /authentication/);
  assert.match(expanded, /database/);
  assert.match(expanded, /cache\.ts/);
});

test("chained updates mark every superseded decision as historical", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-chain-update-");
  try {
    const ledger = startSession(ws.config, { title: "Chained updates" });
    ledger.append("user.message", {
      text: "Decision: use filesystem storage for the application cache.",
    });
    const middle = ledger.append("user.message", {
      text: "Decision: switch from filesystem storage to SQLite for the application cache.",
    });
    const latest = ledger.append("user.message", {
      text: "Decision: replace SQLite with PostgreSQL for the application cache.",
    });
    assert.ok(middle && latest);

    const bundle = buildEvidenceBundle(ws.config, "current application cache storage", {
      budget: 1200,
      limit: 10,
    });
    assert.equal(
      bundle.evidence.find((item) => item.event_id === middle.event_id)?.status,
      "historical",
    );
    assert.equal(
      bundle.evidence.find((item) => item.event_id === latest.event_id)?.status,
      "current",
    );
    const checks = verifyEvidenceClaims(bundle, [
      "use SQLite for the application cache",
      "use PostgreSQL for the application cache",
    ]);
    assert.equal(checks[0].supported, false);
    assert.equal(checks[1].supported, true);
    assert.deepEqual(checks[1].event_ids, [latest.event_id]);
  } finally {
    ws.cleanup();
  }
});

test("instead and Chinese replacement cues supersede the named old decision", () => {
  const cases = [
    {
      name: "english",
      oldText: "Decision: use SQLite for the application cache in src/cache.ts.",
      newText: "Decision: use Redis instead of SQLite for the application cache in src/cache.ts.",
      oldClaim: "use SQLite for the application cache",
      newClaim: "use Redis for the application cache",
    },
    {
      name: "chinese",
      oldText: "決定：src/cache.ts 的快取使用 SQLite。",
      newText: "決定：src/cache.ts 改用 Redis 取代 SQLite 作為快取。",
      oldClaim: "src/cache.ts 的快取使用 SQLite",
      newClaim: "src/cache.ts 改用 Redis 作為快取",
    },
  ];
  for (const item of cases) {
    const ws = makeWorkspace(`fons-mnemosyne-evidence-update-${item.name}-`);
    try {
      const ledger = startSession(ws.config, { title: `Update ${item.name}` });
      const oldDecision = ledger.append("user.message", { text: item.oldText });
      const newDecision = ledger.append("user.message", { text: item.newText });
      assert.ok(oldDecision && newDecision);
      const bundle = buildEvidenceBundle(ws.config, "current src/cache.ts cache storage 快取", {
        budget: 1200,
        limit: 10,
      });
      assert.equal(bundle.conflicts.length, 1);
      assert.equal(bundle.conflicts[0].current_event_id, newDecision.event_id);
      assert.ok(bundle.conflicts[0].historical_event_ids.includes(oldDecision.event_id));
      const checks = verifyEvidenceClaims(bundle, [item.oldClaim, item.newClaim]);
      assert.equal(checks[0].supported, false);
      assert.equal(checks[1].supported, true);
    } finally {
      ws.cleanup();
    }
  }
});

test("cross-session updates do not retire unrelated decisions about the same file", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-cross-file-");
  try {
    const first = startSession(ws.config, { title: "Initial database decisions" });
    const sqlite = first.append("user.message", {
      text: "Decision: use SQLite for durable storage in src/db.ts.",
    });
    const wal = first.append("user.message", {
      text: "Decision: use WAL mode for durable storage in src/db.ts.",
    });
    const second = startSession(ws.config, { title: "Database update" });
    const postgres = second.append("user.message", {
      text: "Decision: replace SQLite with PostgreSQL for durable storage in src/db.ts.",
    });
    assert.ok(sqlite && wal && postgres);

    const bundle = buildEvidenceBundle(ws.config, "current src/db.ts storage", {
      budget: 1200,
      limit: 10,
    });
    assert.equal(bundle.conflicts.length, 1);
    assert.ok(bundle.conflicts[0].historical_event_ids.includes(sqlite.event_id));
    assert.equal(bundle.conflicts[0].historical_event_ids.includes(wal.event_id), false);
    const checks = verifyEvidenceClaims(bundle, [
      "use SQLite for durable storage in src/db.ts",
      "use WAL mode for durable storage in src/db.ts",
      "use PostgreSQL for durable storage in src/db.ts",
    ]);
    assert.equal(checks[0].supported, false);
    assert.equal(checks[1].supported, true);
    assert.equal(checks[2].supported, true);
  } finally {
    ws.cleanup();
  }
});

test("partial retirement keeps unrelated claims in the same event current", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-partial-retirement-");
  try {
    const ledger = startSession(ws.config, { title: "Partial event retirement" });
    const mixed = ledger.append("user.message", {
      text:
        "Decision: use SQLite for durable storage in src/db.ts.\n" +
        "Decision: use WAL mode for durable storage in src/db.ts.",
    });
    ledger.append("user.message", {
      text: "Decision: replace SQLite with PostgreSQL for durable storage in src/db.ts.",
    });
    assert.ok(mixed);

    const bundle = buildEvidenceBundle(ws.config, "SQLite WAL durable storage", {
      budget: 1400,
      limit: 10,
    });
    assert.equal(bundle.evidence.find((item) => item.event_id === mixed.event_id)?.status, "current");
    assert.ok(bundle.partially_retired_event_ids.includes(mixed.event_id));
    assert.equal(bundle.retired_claims.length, 1);
    assert.match(bundle.retired_claims[0].text, /SQLite/);
    const checks = verifyEvidenceClaims(bundle, [
      "use SQLite for durable storage in src/db.ts",
      "use WAL mode for durable storage in src/db.ts",
    ]);
    assert.equal(checks[0].supported, false);
    assert.equal(checks[1].supported, true);
    assert.deepEqual(checks[1].event_ids, [mixed.event_id]);
  } finally {
    ws.cleanup();
  }
});

test("retired values remain blocked when claim extraction truncates a mixed event", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-truncated-retirement-");
  try {
    const ledger = startSession(ws.config, { title: "Truncated retirement" });
    const mixed = ledger.append("user.message", {
      text:
        "Decision: use SQLite for durable storage in src/db.ts. " +
        `${"oldcontext ".repeat(45)}\n` +
        "Decision: use WAL mode for durable storage in src/db.ts.",
    });
    ledger.append("user.message", {
      text: "Decision: replace SQLite with PostgreSQL for durable storage in src/db.ts.",
    });
    assert.ok(mixed);

    const bundle = buildEvidenceBundle(ws.config, "SQLite WAL durable storage", {
      budget: 1400,
      limit: 10,
    });
    assert.ok(bundle.retired_values.includes("sqlite"));
    const checks = verifyEvidenceClaims(bundle, [
      "use SQLite for durable storage in src/db.ts",
      "use WAL mode for durable storage in src/db.ts",
    ]);
    assert.equal(checks[0].supported, false);
    assert.equal(checks[1].supported, true);
    assert.deepEqual(checks[1].event_ids, [mixed.event_id]);
  } finally {
    ws.cleanup();
  }
});

test("long update clauses retain old values beyond the claim extraction limit", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-long-update-");
  try {
    const ledger = startSession(ws.config, { title: "Long update clause" });
    const oldDecision = ledger.append("user.message", {
      text: "Decision: use SQLite for durable storage in src/db.ts.",
    });
    ledger.append("user.message", {
      text:
        "Decision: switch src/db.ts from " +
        `${"filler ".repeat(100)}SQLite to PostgreSQL for durable storage in src/db.ts.`,
    });
    assert.ok(oldDecision);

    const bundle = buildEvidenceBundle(ws.config, "SQLite PostgreSQL durable storage", {
      budget: 1400,
      limit: 10,
    });
    assert.equal(bundle.conflicts.length, 1);
    assert.ok(bundle.conflicts[0].historical_event_ids.includes(oldDecision.event_id));
    assert.ok(bundle.retired_values.includes("sqlite"));
    assert.equal(
      verifyEvidenceClaims(bundle, ["use SQLite for durable storage in src/db.ts"])[0].supported,
      false,
    );
  } finally {
    ws.cleanup();
  }
});

test("claim verification enforces negation, clause order, mood, and supporting citations", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-claims-");
  try {
    const ledger = startSession(ws.config, { title: "Claim boundaries" });
    const event = ledger.append("assistant.message", {
      text: "Use WAL mode. Do not use DELETE mode. Redis is used instead of SQLite.",
    });
    assert.ok(event);
    const bundle = buildEvidenceBundle(ws.config, "WAL mode", { budget: 900, limit: 10 });
    const checks = verifyEvidenceClaims(bundle, [
      "use WAL mode",
      "use DELETE mode",
      "SQLite is used instead of Redis",
      "Should we use WAL mode?",
      "Maybe WAL mode is enabled",
    ]);
    assert.equal(checks[0].supported, true);
    assert.deepEqual(checks[0].event_ids, [event.event_id]);
    for (const check of checks.slice(1)) {
      assert.equal(check.supported, false);
      assert.deepEqual(check.event_ids, []);
    }
  } finally {
    ws.cleanup();
  }
});

test("historical wording requires genuinely historical evidence", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-historical-cue-");
  try {
    const ledger = startSession(ws.config, { title: "Historical claim evidence" });
    const retired = ledger.append("user.message", {
      text: "Decision: SQLite is the application cache.",
    });
    ledger.append("user.message", {
      text: "Decision: Redis replaces SQLite for the application cache.",
    });
    assert.ok(retired);

    const bundle = buildEvidenceBundle(ws.config, "application cache", {
      budget: 1400,
      limit: 10,
    });
    const checks = verifyEvidenceClaims(bundle, [
      "Redis used to be the application cache",
      "Redis is the application cache",
      "SQLite used to be the application cache",
    ]);
    assert.equal(checks[0].supported, false);
    assert.equal(checks[1].supported, true);
    assert.equal(checks[2].supported, true);
    assert.deepEqual(checks[2].event_ids, [retired.event_id]);
  } finally {
    ws.cleanup();
  }
});

test("infinitive used-to phrasing does not fabricate historical support", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-infinitive-history-");
  try {
    const ledger = startSession(ws.config, { title: "Infinitive purpose" });
    const source = ledger.append("assistant.message", {
      text: "Decision: Redis is used to replace SQLite for the application cache.",
    });
    assert.ok(source);

    const bundle = buildEvidenceBundle(ws.config, "application cache", {
      budget: 1200,
      limit: 10,
    });
    const check = verifyEvidenceClaims(bundle, [
      "Redis used to be the application cache",
    ])[0];
    assert.equal(check.supported, false);
    assert.deepEqual(check.event_ids, []);
  } finally {
    ws.cleanup();
  }
});

test("claim verification requires every factual clause to be supported", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-multiclause-");
  try {
    const ledger = startSession(ws.config, { title: "Multi-clause claims" });
    ledger.append("assistant.message", { text: "Use WAL mode." });
    const bundle = buildEvidenceBundle(ws.config, "WAL mode", { budget: 900, limit: 10 });
    const checks = verifyEvidenceClaims(bundle, [
      "Use WAL mode. Use PostgreSQL.",
      "Use WAL mode. Maybe PostgreSQL is enabled.",
    ]);
    for (const check of checks) {
      assert.equal(check.supported, false);
      assert.deepEqual(check.event_ids, []);
    }
    assert.ok(checks[0].missing_terms.includes("postgresql"));
  } finally {
    ws.cleanup();
  }
});

test("evidence verification rejects modified blobs without rewriting the ledger", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-blob-");
  try {
    ws.config.blobThresholdBytes = 16;
    const ledger = startSession(ws.config, { title: "Blob integrity" });
    const event = ledger.append("user.message", {
      text: `blob-evidence-canary ${"x".repeat(5000)}`,
    });
    assert.ok(event);
    const payload = event.payload;
    assert.equal(typeof payload, "object");
    const blobRef = payload && typeof payload === "object" && "text" in payload
      ? payload.text
      : undefined;
    if (!blobRef || typeof blobRef !== "object" || !("id" in blobRef)) {
      assert.fail("large text should be stored as a blob reference");
    }
    const blobFile = path.join(ws.config.paths.blobs, `${String(blobRef.id)}.txt`);
    fs.writeFileSync(blobFile, "tampered blob", "utf8");
    const eventsFile = sessionFile(ws.config, ledger.meta.id, "events.jsonl");
    const before = fs.readFileSync(eventsFile, "utf8");

    const bundle = buildEvidenceBundle(ws.config, "blob-evidence-canary");
    assert.ok(bundle.warnings.some((warning) => /blob integrity mismatch/.test(warning)));
    assert.equal(bundle.citations.length, 0);
    assert.equal(fs.readFileSync(eventsFile, "utf8"), before);
  } finally {
    ws.cleanup();
  }
});

test("evidence returned text is excerpted and long queries still honor the budget", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-budget-");
  try {
    const ledger = startSession(ws.config, { title: "Bounded evidence" });
    ledger.append("file.changed", {
      path: "src/large.ts",
      content: `bounded-evidence-canary ${"z".repeat(20_000)}`,
    });
    const bundle = buildEvidenceBundle(ws.config, "bounded-evidence-canary ".repeat(500), {
      budget: 128,
      limit: 10,
    });
    assert.ok(bundle.tokens <= 128);
    assert.ok(JSON.stringify(bundle.evidence).length < 4000);
    assert.ok(bundle.evidence.every((item) => item.text.length <= 702));
    const cjkBundle = buildEvidenceBundle(ws.config, "記憶".repeat(300), {
      budget: 128,
      limit: 10,
    });
    assert.ok(cjkBundle.tokens <= 128);
  } finally {
    ws.cleanup();
  }
});

test("final file state queries prefer the content snapshot over decision updates", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-file-state-");
  try {
    const ledger = startSession(ws.config, { title: "Final file state" });
    ledger.append("user.message", {
      text: "Decision: switch src/config.ts from the previous value to enabled for the application cache.",
    });
    ledger.append("file.edit", {
      path: "src/config.ts",
      diff: "+export const cache = \"enabled\";",
    });
    const snapshot = ledger.append("file.changed", {
      path: "src/config.ts",
      content: "export const cache = \"enabled\";\n// final-file-state-canary\n",
    });
    assert.ok(snapshot);

    const bundle = buildEvidenceBundle(ws.config, "final file state src/config.ts", {
      budget: 900,
      limit: 10,
    });
    assert.equal(bundle.evidence[0]?.event_id, snapshot.event_id);
    assert.match(bundle.markdown, /final-file-state-canary/);
    assert.deepEqual(bundle.citations, [snapshot.event_id]);
  } finally {
    ws.cleanup();
  }
});

test("final file state normalizes dot segments before selecting an unscored edit", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-latest-edit-");
  try {
    const ledger = startSession(ws.config, { title: "Latest file edit" });
    ledger.append("file.changed", {
      path: "D:/repo/./src/config.ts",
      content: "export const cache = \"old\";\n// final-state-token\n",
    });
    const latest = ledger.append("file.edit", {
      path: "D:/repo/src/config.ts",
      diff: "+export const cache = \"new\";",
    });
    assert.ok(latest);

    const bundle = buildEvidenceBundle(ws.config, "final file state src/config.ts final-state-token", {
      budget: 900,
      limit: 10,
    });
    assert.equal(bundle.evidence[0]?.event_id, latest.event_id);
    assert.deepEqual(bundle.citations, [latest.event_id]);
  } finally {
    ws.cleanup();
  }
});

test("evidence rejects invalid and reversed time filters", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-time-");
  try {
    startSession(ws.config, { title: "Evidence time" });
    assert.throws(() => buildEvidenceBundle(ws.config, "query", { from: "not-a-date" }), /Invalid evidence from time/);
    assert.throws(
      () => buildEvidenceBundle(ws.config, "query", {
        from: "2026-02-02T00:00:00.000Z",
        to: "2026-02-01T00:00:00.000Z",
      }),
      /reversed/,
    );
  } finally {
    ws.cleanup();
  }
});

test("file-topic switch syntax retires only the named old value", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-switch-topic-");
  try {
    const first = startSession(ws.config, { title: "Initial storage decisions" });
    const sqlite = first.append("user.message", {
      text: "Decision: use SQLite for durable storage in src/db.ts.",
    });
    const wal = first.append("user.message", {
      text: "Decision: use WAL mode for durable storage in src/db.ts.",
    });
    const second = startSession(ws.config, { title: "Storage update" });
    const postgres = second.append("user.message", {
      text: "Decision: switch src/db.ts from SQLite to PostgreSQL for durable storage.",
    });
    assert.ok(sqlite && wal && postgres);

    const bundle = buildEvidenceBundle(ws.config, "current src/db.ts storage", {
      budget: 1200,
      limit: 10,
    });
    assert.equal(bundle.conflicts.length, 1);
    assert.ok(bundle.conflicts[0].historical_event_ids.includes(sqlite.event_id));
    assert.equal(bundle.conflicts[0].historical_event_ids.includes(wal.event_id), false);
    const checks = verifyEvidenceClaims(bundle, [
      "use SQLite for durable storage in src/db.ts",
      "use WAL mode for durable storage in src/db.ts",
      "use PostgreSQL for durable storage",
    ]);
    assert.equal(checks[0].supported, false);
    assert.equal(checks[1].supported, true);
    assert.equal(checks[2].supported, true);
  } finally {
    ws.cleanup();
  }
});

test("updates for different files do not retire each other's decisions", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-disjoint-files-");
  try {
    const ledger = startSession(ws.config, { title: "Independent file updates" });
    const first = ledger.append("user.message", {
      text: "Decision: use SQLite for durable storage in src/a.ts.",
    });
    const second = ledger.append("user.message", {
      text: "Decision: switch src/b.ts from SQLite to PostgreSQL for durable storage.",
    });
    assert.ok(first && second);

    const bundle = buildEvidenceBundle(ws.config, "SQLite durable storage", {
      budget: 1200,
      limit: 10,
    });
    assert.equal(bundle.conflicts.length, 0);
    assert.equal(
      bundle.evidence.find((item) => item.event_id === first.event_id)?.status,
      "unresolved",
    );
    const checks = verifyEvidenceClaims(bundle, [
      "use SQLite for durable storage in src/a.ts",
      "use PostgreSQL for durable storage",
    ]);
    assert.equal(checks[0].supported, true);
    assert.equal(checks[1].supported, true);
  } finally {
    ws.cleanup();
  }
});

test("ordinary queries still retire superseded decisions", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-implicit-conflict-");
  try {
    const ledger = startSession(ws.config, { title: "Implicit conflict" });
    const oldDecision = ledger.append("user.message", {
      text: "Decision: use SQLite for the application cache.",
    });
    const newDecision = ledger.append("user.message", {
      text: "Decision: use Redis instead of SQLite for the application cache.",
    });
    assert.ok(oldDecision && newDecision);

    const bundle = buildEvidenceBundle(ws.config, "application cache", {
      budget: 1200,
      limit: 10,
    });
    assert.equal(bundle.conflicts.length, 1);
    assert.equal(bundle.conflicts[0].current_event_id, newDecision.event_id);
    assert.ok(bundle.conflicts[0].historical_event_ids.includes(oldDecision.event_id));
    const checks = verifyEvidenceClaims(bundle, [
      "use SQLite for the application cache",
      "use Redis for the application cache",
    ]);
    assert.equal(checks[0].supported, false);
    assert.equal(checks[1].supported, true);
  } finally {
    ws.cleanup();
  }
});

test("leading, passive, and contextual replacements preserve claim direction", () => {
  const cases = [
    {
      name: "leading-instead",
      oldText: "Decision: use SQLite for the application cache.",
      newText: "Decision: Instead of SQLite, use Redis for the application cache.",
      oldClaim: "use SQLite for the application cache",
      newClaim: "use Redis for the application cache",
    },
    {
      name: "passive-replace",
      oldText: "Decision: use SQLite for durable storage.",
      newText: "Decision: SQLite was replaced with PostgreSQL for durable storage.",
      oldClaim: "use SQLite for durable storage",
      newClaim: "use PostgreSQL for durable storage",
      reversedClaim: "SQLite replaced PostgreSQL for durable storage",
    },
    {
      name: "contextual-value",
      oldText: "Decision: use SQLite for the cache backend.",
      newText: "Decision: replace SQLite with PostgreSQL cache backend for durable storage.",
      oldClaim: "Use SQLite for cache backend",
      newClaim: "use PostgreSQL for cache backend",
    },
    {
      name: "subject-replaces",
      oldText: "Decision: use SQLite for the application cache.",
      newText: "Decision: Redis replaces SQLite for the application cache.",
      oldClaim: "use SQLite for the application cache",
      newClaim: "use Redis for the application cache",
    },
    {
      name: "passive-by",
      oldText: "Decision: use SQLite for durable storage.",
      newText: "Decision: SQLite was replaced by PostgreSQL for durable storage.",
      oldClaim: "use SQLite for durable storage",
      newClaim: "use PostgreSQL for durable storage",
    },
    {
      name: "switch-to-from",
      oldText: "Decision: use SQLite for the application cache.",
      newText: "Decision: switch to Redis from SQLite for the application cache.",
      oldClaim: "use SQLite for the application cache",
      newClaim: "use Redis for the application cache",
    },
    {
      name: "no-longer-use",
      oldText: "Decision: use SQLite for the application cache.",
      newText: "Decision: no longer use SQLite; use Redis for the application cache.",
      oldClaim: "use SQLite for the application cache",
      newClaim: "use Redis for the application cache",
    },
    {
      name: "no-longer-passive",
      oldText: "Decision: use SQLite for durable storage.",
      newText: "Decision: SQLite is no longer used; use PostgreSQL for durable storage.",
      oldClaim: "use SQLite for durable storage",
      newClaim: "use PostgreSQL for durable storage",
    },
    {
      name: "chinese-from",
      oldText: "決定：快取使用 SQLite。",
      newText: "決定：從 SQLite 改為 Redis 作為快取。",
      oldClaim: "快取使用 SQLite",
      newClaim: "從 SQLite 改為 Redis 作為快取",
      query: "SQLite Redis 快取",
    },
  ];
  for (const item of cases) {
    const ws = makeWorkspace(`fons-mnemosyne-evidence-relation-${item.name}-`);
    try {
      const ledger = startSession(ws.config, { title: `Relation ${item.name}` });
      const oldDecision = ledger.append("user.message", { text: item.oldText });
      const newDecision = ledger.append("user.message", { text: item.newText });
      assert.ok(oldDecision && newDecision);
      const query = "query" in item && item.query ? item.query : "current cache storage backend";
      const bundle = buildEvidenceBundle(ws.config, query, {
        budget: 1200,
        limit: 10,
      });
      assert.equal(bundle.conflicts.length, 1);
      assert.equal(bundle.conflicts[0].current_event_id, newDecision.event_id);
      assert.ok(bundle.conflicts[0].historical_event_ids.includes(oldDecision.event_id));
      const claims = [item.oldClaim, item.newClaim];
      if ("reversedClaim" in item && item.reversedClaim) claims.push(item.reversedClaim);
      const checks = verifyEvidenceClaims(bundle, claims);
      assert.equal(checks[0].supported, false);
      assert.equal(checks[1].supported, true);
      if (checks[2]) assert.equal(checks[2].supported, false);
    } finally {
      ws.cleanup();
    }
  }
});

test("no-longer-supported statements retire the old value", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-no-longer-supported-");
  try {
    const ledger = startSession(ws.config, { title: "No longer supported" });
    const oldDecision = ledger.append("user.message", {
      text: "Decision: use SQLite for the application cache.",
    });
    ledger.append("user.message", {
      text: "Decision: SQLite is no longer supported for the application cache.",
    });
    assert.ok(oldDecision);

    const bundle = buildEvidenceBundle(ws.config, "SQLite application cache", {
      budget: 1200,
      limit: 10,
    });
    assert.equal(bundle.conflicts.length, 1);
    assert.ok(bundle.conflicts[0].historical_event_ids.includes(oldDecision.event_id));
    assert.equal(
      verifyEvidenceClaims(bundle, ["use SQLite for the application cache"])[0].supported,
      false,
    );
  } finally {
    ws.cleanup();
  }
});

test("structured session and event references preserve ordinal after forgetting", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-structured-");
  try {
    const ledger = startSession(ws.config, { title: "Structured references session 1" });
    const first = ledger.append("user.message", { text: "shared-topic first-event-canary" });
    const second = ledger.append("user.message", { text: "shared-topic second-event-canary" });
    ledger.append("user.message", { text: "shared-topic third-event-canary" });
    assert.ok(first && second);
    applyForget(ws.config, first.ts_utc, first.ts_utc, { dryRun: false });

    const bundle = buildEvidenceBundle(
      ws.config,
      "What is recorded for Structured references session 1 shared-topic event 2?",
      { budget: 900, limit: 10 },
    );
    assert.equal(bundle.evidence[0]?.event_id, second.event_id);
    assert.ok(bundle.citations.includes(second.event_id));
    assert.equal(bundle.citations.includes(first.event_id), false);
    assert.doesNotMatch(JSON.stringify(bundle.evidence), /first-event-canary/);
  } finally {
    ws.cleanup();
  }
});

test("stale file and tool text cannot validate a retired decision", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-stale-source-");
  try {
    const ledger = startSession(ws.config, { title: "Stale source decisions" });
    ledger.append("user.message", {
      text: "Decision: use SQLite for the application cache.",
    });
    const current = ledger.append("user.message", {
      text: "Decision: use Redis instead of SQLite for the application cache.",
    });
    ledger.append("file.changed", {
      path: "src/cache.ts",
      content: "// use SQLite for the application cache",
    });
    ledger.append("tool.result", {
      tool: "inspect",
      output: "use SQLite for the application cache",
    });
    assert.ok(current);

    const bundle = buildEvidenceBundle(ws.config, "application cache", {
      budget: 1400,
      limit: 10,
    });
    assert.equal(bundle.conflicts.length, 1);
    const checks = verifyEvidenceClaims(bundle, [
      "use SQLite for the application cache",
      "use Redis for the application cache",
    ]);
    assert.equal(checks[0].supported, false);
    assert.equal(checks[1].supported, true);
  } finally {
    ws.cleanup();
  }
});

test("relevant replacements are detected beyond the rendered candidate limit", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-wide-conflict-");
  try {
    const ledger = startSession(ws.config, { title: "Wide conflict pool" });
    ledger.append("user.message", {
      text: "Decision: use SQLite for cache needle.",
    });
    ledger.append("user.message", {
      text: "Decision: use Redis instead of SQLite for cache needle.",
    });
    for (let index = 0; index < 35; index++) {
      ledger.append("assistant.message", {
        text: `cache needle cache needle cache needle ${index}`,
      });
    }

    const bundle = buildEvidenceBundle(ws.config, "cache needle", {
      budget: 1400,
      limit: 6,
    });
    assert.equal(bundle.conflicts.length, 1);
    assert.equal(verifyEvidenceClaims(bundle, ["use SQLite for cache needle"])[0].supported, false);
  } finally {
    ws.cleanup();
  }
});

test("ledger sequence breaks timestamp ties when ordering replacements", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-28T00:00:00.000Z") });
  const ws = makeWorkspace("fons-mnemosyne-evidence-timestamp-tie-");
  try {
    const ledger = startSession(ws.config, { title: "Timestamp tie" });
    let randomByte = 255;
    t.mock.method(crypto, "randomBytes", (size: number) => Buffer.alloc(size, randomByte--));
    ledger.append("user.message", {
      text: "Decision: use SQLite for the application cache.",
    });
    const current = ledger.append("user.message", {
      text: "Decision: use Redis instead of SQLite for the application cache.",
    });
    assert.ok(current);
    assert.ok(ledger.events.at(-2)!.seq < ledger.events.at(-1)!.seq);

    const bundle = buildEvidenceBundle(ws.config, "application cache", {
      budget: 1200,
      limit: 10,
    });
    assert.equal(bundle.conflicts.length, 1);
    assert.equal(bundle.conflicts[0].current_event_id, current.event_id);
    assert.equal(verifyEvidenceClaims(bundle, ["use SQLite for the application cache"])[0].supported, false);
  } finally {
    ws.cleanup();
  }
});

test("explicit replacement direction survives cross-session timestamp ties", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-28T00:00:00.000Z") });
  const ws = makeWorkspace("fons-mnemosyne-evidence-cross-session-tie-");
  try {
    let randomByte = 255;
    t.mock.method(crypto, "randomBytes", (size: number) => Buffer.alloc(size, randomByte--));
    const oldSession = startSession(ws.config, { title: "Old tied session" });
    oldSession.append("user.message", {
      text: "Decision: use SQLite for the application cache.",
    });
    const updateSession = startSession(ws.config, { title: "Update tied session" });
    const current = updateSession.append("user.message", {
      text: "Decision: use Redis instead of SQLite for the application cache.",
    });
    assert.ok(current);
    assert.ok(oldSession.meta.id.localeCompare(updateSession.meta.id) > 0);

    const bundle = buildEvidenceBundle(ws.config, "application cache", {
      budget: 1200,
      limit: 10,
    });
    assert.equal(bundle.conflicts.length, 1);
    assert.equal(bundle.conflicts[0].current_event_id, current.event_id);
    assert.equal(
      verifyEvidenceClaims(bundle, ["use SQLite for the application cache"])[0].supported,
      false,
    );
  } finally {
    ws.cleanup();
  }
});

test("session-scoped queries do not cite conflicts from other sessions", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-session-conflict-scope-");
  try {
    const first = startSession(ws.config, { title: "Scoped recall session 1" });
    const baseline = first.append("user.message", {
      text: "shared-topic baseline-canary",
    });
    const second = startSession(ws.config, { title: "Scoped recall session 2" });
    second.append("user.message", {
      text: "Decision: use SQLite for shared-topic.",
    });
    const unrelated = second.append("user.message", {
      text: "Decision: use Redis instead of SQLite for shared-topic.",
    });
    assert.ok(baseline && unrelated);

    const bundle = buildEvidenceBundle(ws.config, "shared-topic in session 1", {
      budget: 1200,
      limit: 10,
    });
    assert.equal(bundle.conflicts.length, 0);
    assert.deepEqual(bundle.retired_values, []);
    assert.doesNotMatch(bundle.markdown, /Decision conflict/);
    assert.ok(bundle.citations.includes(baseline.event_id));
  } finally {
    ws.cleanup();
  }
});

test("cue-free stale file text cannot validate a retired decision", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-stale-cue-free-");
  try {
    const ledger = startSession(ws.config, { title: "Cue-free stale source" });
    ledger.append("user.message", {
      text: "Decision: SQLite is the application cache backend.",
    });
    const current = ledger.append("user.message", {
      text: "Decision: Redis replaces SQLite for the application cache backend.",
    });
    const staleFile = ledger.append("file.changed", {
      path: "src/cache.ts",
      content: "SQLite application cache backend.",
    });
    assert.ok(current && staleFile);

    const bundle = buildEvidenceBundle(ws.config, "application cache", {
      budget: 1200,
      limit: 10,
    });
    assert.equal(bundle.conflicts.length, 1);
    assert.ok(bundle.citations.includes(staleFile.event_id));
    const checks = verifyEvidenceClaims(bundle, [
      "SQLite application cache backend",
      "Redis application cache backend",
    ]);
    assert.equal(checks[0].supported, false);
    assert.equal(checks[1].supported, true);
  } finally {
    ws.cleanup();
  }
});

test("retired values do not suppress explicitly unrelated file scopes", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-retirement-file-scope-");
  try {
    const ledger = startSession(ws.config, { title: "File-scoped retirement" });
    ledger.append("user.message", {
      text: "Decision: use SQLite for durable storage in src/a.ts.",
    });
    const current = ledger.append("user.message", {
      text: "Decision: switch from SQLite to PostgreSQL for durable storage in src/a.ts.",
    });
    const unrelated = ledger.append("tool.result", {
      tool: "inspect",
      output:
        "Decision: use SQLite for cache in src/b.ts.\n" +
        "Decision: switch from SQLite to PostgreSQL for durable storage in src/a.ts.",
    });
    assert.ok(current && unrelated);

    const bundle = buildEvidenceBundle(ws.config, "SQLite", { budget: 1400, limit: 10 });
    assert.equal(bundle.conflicts.length, 1);
    assert.deepEqual(bundle.conflicts[0].files, ["src/a.ts"]);
    assert.deepEqual(bundle.retired_value_scopes, [{ value: "sqlite", files: ["src/a.ts"] }]);
    const checks = verifyEvidenceClaims(bundle, [
      "use SQLite for cache in src/b.ts",
      "use SQLite for cache",
      "use SQLite for durable storage in src/a.ts",
    ]);
    assert.equal(checks[0].supported, true);
    assert.deepEqual(checks[0].event_ids, [unrelated.event_id]);
    assert.equal(checks[1].supported, false);
    assert.equal(checks[2].supported, false);
  } finally {
    ws.cleanup();
  }
});

test("unrendered conflicts still retire stale file-supported claims", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-unrendered-conflict-");
  try {
    const ledger = startSession(ws.config, { title: "Unrendered conflict" });
    ledger.append("user.message", {
      text: `Decision: use SQLite for application cache. ${"old context ".repeat(120)}`,
    });
    ledger.append("user.message", {
      text: `Decision: use Redis instead of SQLite for application cache. ${"new context ".repeat(120)}`,
    });
    const staleFile = ledger.append("file.changed", {
      path: "src/cache.ts",
      content: "use SQLite for application cache stale-file-canary",
    });
    assert.ok(staleFile);

    const bundle = buildEvidenceBundle(
      ws.config,
      "application cache stale-file-canary",
      { budget: 256, limit: 10 },
    );
    assert.equal(bundle.conflicts.length, 0);
    assert.ok(bundle.retired_values.length > 0);
    assert.ok(bundle.citations.includes(staleFile.event_id));
    assert.equal(
      verifyEvidenceClaims(bundle, ["use SQLite for application cache"])[0].supported,
      false,
    );
  } finally {
    ws.cleanup();
  }
});

test("unscoped replacements retire stale text across all files", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-unscoped-retirement-");
  try {
    const ledger = startSession(ws.config, { title: "Unscoped retirement" });
    ledger.append("user.message", {
      text: "Decision: use SQLite for application storage in src/a.ts.",
    });
    ledger.append("user.message", {
      text: "Decision: use SQLite for application storage in src/b.ts.",
    });
    ledger.append("user.message", {
      text: "Decision: replace SQLite with PostgreSQL.",
    });
    const stale = ledger.append("tool.result", {
      tool: "inspect",
      output: "use SQLite for application storage in src/c.ts",
    });
    assert.ok(stale);

    const bundle = buildEvidenceBundle(ws.config, "SQLite application storage", {
      budget: 1400,
      limit: 10,
    });
    assert.ok(bundle.conflicts.length >= 1);
    assert.ok(bundle.retired_value_scopes.every((scope) => scope.files.length === 0));
    assert.equal(
      verifyEvidenceClaims(bundle, ["use SQLite for application storage in src/c.ts"])[0]
        .supported,
      false,
    );
  } finally {
    ws.cleanup();
  }
});

test("one event can retire replacements for multiple files", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-multi-file-update-");
  try {
    const ledger = startSession(ws.config, { title: "Multi-file update" });
    ledger.append("user.message", {
      text:
        "Decision: use SQLite for storage in src/a.ts.\n" +
        "Decision: use Filesystem for storage in src/b.ts.",
    });
    ledger.append("user.message", {
      text:
        "Decision: switch src/a.ts from SQLite to PostgreSQL.\n" +
        "Decision: switch src/b.ts from Filesystem to Redis.",
    });

    const bundle = buildEvidenceBundle(ws.config, "SQLite Filesystem storage", {
      budget: 1400,
      limit: 10,
    });
    assert.equal(bundle.conflicts.length, 2);
    assert.deepEqual(
      bundle.retired_value_scopes.map((scope) => scope.value).sort(),
      ["filesystem", "sqlite"],
    );
    const checks = verifyEvidenceClaims(bundle, [
      "use SQLite for storage in src/a.ts",
      "use Filesystem for storage in src/b.ts",
    ]);
    assert.equal(checks[0].supported, false);
    assert.equal(checks[1].supported, false);
  } finally {
    ws.cleanup();
  }
});

test("parallel replacements keep retired values paired with their files", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-parallel-retirement-");
  try {
    const ledger = startSession(ws.config, { title: "Parallel replacement scopes" });
    const mixed = ledger.append("user.message", {
      text:
        "Decision: use SQLite for storage in src/a.ts.\n" +
        "Decision: use Filesystem for storage in src/b.ts.\n" +
        "Decision: use SQLite for storage in src/b.ts.\n" +
        "Decision: use Filesystem for storage in src/a.ts.",
    });
    ledger.append("user.message", {
      text:
        "Decision: switch src/a.ts and \"src/b.ts\" from SQLite and Filesystem " +
        "to PostgreSQL and Redis.",
    });
    assert.ok(mixed);

    const bundle = buildEvidenceBundle(ws.config, "SQLite Filesystem storage", {
      budget: 1400,
      limit: 10,
    });
    assert.deepEqual(
      bundle.retired_value_scopes.map((scope) => ({
        value: scope.value,
        files: scope.files,
      })),
      [
        { value: "sqlite", files: ["src/a.ts"] },
        { value: "filesystem", files: ["src/b.ts"] },
      ],
    );
    const checks = verifyEvidenceClaims(bundle, [
      "use SQLite for storage in src/a.ts",
      "use Filesystem for storage in src/b.ts",
      "use SQLite for storage in src/b.ts",
      "use Filesystem for storage in src/a.ts",
    ]);
    assert.equal(checks[0].supported, false);
    assert.equal(checks[1].supported, false);
    assert.equal(checks[2].supported, true);
    assert.equal(checks[3].supported, true);
    assert.deepEqual(checks[2].event_ids, [mixed.event_id]);
    assert.deepEqual(checks[3].event_ids, [mixed.event_id]);
  } finally {
    ws.cleanup();
  }
});

test("same-event retirement remains visible beyond the rendered excerpt", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-same-event-long-");
  try {
    const ledger = startSession(ws.config, { title: "Long same-event update" });
    ledger.append("user.message", {
      text:
        "Decision: use SQLite for durable storage in src/db.ts.\n" +
        `${"oldcontext ".repeat(80)}\n` +
        "Later decision: replace SQLite with Redis for durable storage in src/db.ts.",
    });
    const bundle = buildEvidenceBundle(ws.config, "SQLite durable storage", {
      budget: 900,
      limit: 10,
    });
    assert.equal(bundle.retired_value_scopes.length, 1);
    assert.equal(bundle.retired_value_scopes[0].value, "sqlite");
    assert.deepEqual(bundle.retired_value_scopes[0].files, ["src/db.ts"]);
    const checks = verifyEvidenceClaims(bundle, [
      "use SQLite for durable storage in src/db.ts",
      "use Redis for durable storage in src/db.ts",
    ]);
    assert.equal(checks[0].supported, false);
    assert.equal(checks[1].supported, true);
  } finally {
    ws.cleanup();
  }
});

test("same-line parallel replacements retire every paired file value", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-same-line-parallel-");
  try {
    const ledger = startSession(ws.config, { title: "Same-line parallel update" });
    const sqlite = ledger.append("user.message", {
      text: "Decision: use SQLite for storage in src/a.ts.",
    });
    const filesystem = ledger.append("user.message", {
      text: "Decision: use Filesystem for storage in src/b.ts.",
    });
    ledger.append("user.message", {
      text:
        "Decision: switch src/a.ts from SQLite to PostgreSQL and " +
        "src/b.ts from Filesystem to Redis.",
    });
    assert.ok(sqlite && filesystem);

    const bundle = buildEvidenceBundle(ws.config, "SQLite Filesystem storage", {
      budget: 1400,
      limit: 10,
    });
    assert.deepEqual(
      bundle.retired_value_scopes.map((scope) => ({
        value: scope.value,
        files: scope.files,
      })),
      [
        { value: "sqlite", files: ["src/a.ts"] },
        { value: "filesystem", files: ["src/b.ts"] },
      ],
    );
    const checks = verifyEvidenceClaims(bundle, [
      "use SQLite for storage in src/a.ts",
      "use Filesystem for storage in src/b.ts",
    ]);
    assert.equal(checks[0].supported, false);
    assert.equal(checks[1].supported, false);
  } finally {
    ws.cleanup();
  }
});

test("claim terms match whole tokens instead of substrings", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-token-boundary-");
  try {
    const ledger = startSession(ws.config, { title: "Token boundaries" });
    ledger.append("assistant.message", { text: "SQLite is unsupported." });
    const bundle = buildEvidenceBundle(ws.config, "SQLite", { budget: 700, limit: 10 });
    const checks = verifyEvidenceClaims(bundle, [
      "SQLite is supported",
      "SQLite is unsupported",
    ]);
    assert.equal(checks[0].supported, false);
    assert.equal(checks[1].supported, true);
  } finally {
    ws.cleanup();
  }
});

test("file scopes preserve spaces and normalize path separators", () => {
  const cases = [
    { name: "spaces", oldFile: "src/a cache.ts", newFile: "src/b cache.ts", conflicts: 0 },
    { name: "separators", oldFile: "src\\cache.ts", newFile: "src/cache.ts", conflicts: 1 },
    { name: "dot-segments", oldFile: "D:/repo/./src/cache.ts", newFile: "D:/repo/src/cache.ts", conflicts: 1 },
    { name: "absolute-relative", oldFile: "D:/repo/src/cache.ts", newFile: "src/cache.ts", conflicts: 1 },
    { name: "root-absolute-relative", oldFile: "cache.ts", newFile: "D:/repo/cache.ts", conflicts: 1 },
  ];
  for (const item of cases) {
    const ws = makeWorkspace(`fons-mnemosyne-evidence-path-${item.name}-`);
    try {
      const ledger = startSession(ws.config, { title: `Path ${item.name}` });
      ledger.append("user.message", {
        text: `Decision: use SQLite for durable storage in ${item.oldFile}.`,
      });
      ledger.append("user.message", {
        text: `Decision: switch ${item.newFile} from SQLite to PostgreSQL for durable storage.`,
      });
      const bundle = buildEvidenceBundle(ws.config, "SQLite durable storage", {
        budget: 1200,
        limit: 10,
      });
      assert.equal(bundle.conflicts.length, item.conflicts);
      assert.equal(
        verifyEvidenceClaims(bundle, [`use SQLite for durable storage in ${item.oldFile}`])[0]
          .supported,
        item.conflicts === 0,
      );
    } finally {
      ws.cleanup();
    }
  }
});

test("same-event replacements retire earlier clauses", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-same-event-");
  try {
    const ledger = startSession(ws.config, { title: "Same-event update" });
    ledger.append("assistant.message", {
      text: "Decision: use SQLite for the application cache. Decision: replace SQLite with Redis for the application cache.",
    });
    const bundle = buildEvidenceBundle(ws.config, "application cache", {
      budget: 1200,
      limit: 10,
    });
    const checks = verifyEvidenceClaims(bundle, [
      "use SQLite for the application cache",
      "use Redis for the application cache",
    ]);
    assert.equal(checks[0].supported, false);
    assert.equal(checks[1].supported, true);
  } finally {
    ws.cleanup();
  }
});

test("short Chinese replacement values still retire old claims", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-short-cjk-");
  try {
    const ledger = startSession(ws.config, { title: "Short Chinese update" });
    ledger.append("user.message", { text: "決定：使用甲。" });
    ledger.append("user.message", { text: "決定：不再使用甲，改用乙。" });
    const bundle = buildEvidenceBundle(ws.config, "甲 乙", { budget: 900, limit: 10 });
    assert.equal(bundle.conflicts.length, 1);
    const checks = verifyEvidenceClaims(bundle, ["使用甲", "不再使用甲，改用乙"]);
    assert.equal(checks[0].supported, false);
    assert.equal(checks[1].supported, true);
  } finally {
    ws.cleanup();
  }
});

test("evidence verification never mutates ledger lock state", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-readonly-");
  try {
    const ledger = startSession(ws.config, { title: "Read-only evidence" });
    ledger.append("user.message", { text: "readonly-lock-canary" });
    const lockFile = path.join(ws.config.paths.sessions, ledger.meta.id, ".ledger.lock");
    const lockContents = "stale-readonly-lock-canary\n";
    fs.writeFileSync(lockFile, lockContents, "utf8");

    const bundle = buildEvidenceBundle(ws.config, "readonly-lock-canary");
    assert.ok(bundle.citations.length > 0);
    assert.equal(fs.readFileSync(lockFile, "utf8"), lockContents);
  } finally {
    ws.cleanup();
  }
});

test("evidence rejects a valid truncated prefix instead of repairing it", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-prefix-");
  try {
    const ledger = startSession(ws.config, { title: "Truncated prefix" });
    ledger.append("user.message", { text: "prefix-first-event" });
    ledger.append("user.message", { text: "prefix-second-event" });
    const eventsFile = sessionFile(ws.config, ledger.meta.id, "events.jsonl");
    const lines = fs.readFileSync(eventsFile, "utf8").trim().split(/\r?\n/);
    const truncated = `${lines[0]}\n`;
    fs.writeFileSync(eventsFile, truncated, "utf8");

    const bundle = buildEvidenceBundle(ws.config, "prefix-first-event");
    assert.ok(bundle.warnings.some((warning) => /metadata/.test(warning)));
    assert.equal(bundle.citations.length, 0);
    assert.equal(fs.readFileSync(eventsFile, "utf8"), truncated);
  } finally {
    ws.cleanup();
  }
});

test("as-of evidence clips future claims, conflicts, and retirement scopes", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-as-of-claims-");
  try {
    const ledger = startSession(ws.config, { title: "As-of claims" });
    const decision = ledger.append("user.message", {
      text: "Decision: use SQLite for storage in src/asof.ts.",
    });
    assert.ok(decision);
    const cutoff = decision.ts_utc;
    ledger.append("user.message", {
      text: "Decision: switch src/asof.ts from SQLite to PostgreSQL.",
    });

    const full = buildEvidenceBundle(ws.config, "SQLite storage src/asof.ts", {
      budget: 1400,
      limit: 10,
    });
    assert.ok(full.conflicts.length >= 1);
    assert.ok(full.retired_value_scopes.some((scope) => scope.value === "sqlite"));

    const clipped = buildEvidenceBundle(ws.config, "SQLite storage src/asof.ts", {
      budget: 1400,
      limit: 10,
      to: cutoff,
    });
    assert.equal(clipped.conflicts.length, 0);
    assert.equal(clipped.retired_value_scopes.length, 0);
    assert.ok(clipped.citations.includes(decision.event_id));
    assert.doesNotMatch(clipped.markdown, /PostgreSQL/);
  } finally {
    ws.cleanup();
  }
});

test("negated contractions and instead-of clauses cannot retire a live decision", () => {
  const ws = makeWorkspace("fons-mnemosyne-evidence-negated-mixed-");
  try {
    const ledger = startSession(ws.config, { title: "Negated mixed updates" });
    const live = ledger.append("user.message", {
      text: "Decision: use SQLite for application cache in src/cache.ts.",
    });
    ledger.append("user.message", {
      text:
        "We won't switch cache storage to Redis; however, use WAL mode for SQLite.",
    });
    ledger.append("user.message", {
      text:
        "Instead of switching cache storage to Redis, use SQLite. " +
        "Do not replace the cache storage with Redis.",
    });
    assert.ok(live);

    const bundle = buildEvidenceBundle(ws.config, "SQLite application cache", {
      budget: 1400,
      limit: 10,
    });
    assert.equal(bundle.conflicts.length, 0);
    assert.equal(bundle.retired_value_scopes.length, 0);
    assert.equal(
      verifyEvidenceClaims(bundle, ["use SQLite for application cache in src/cache.ts"])[0]
        .supported,
      true,
    );
  } finally {
    ws.cleanup();
  }
});
