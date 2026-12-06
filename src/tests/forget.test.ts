import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { sessionFile } from "../core/config.js";
import { exportSession, sessionMarkdown } from "../core/export.js";
import { ensurePagesForSession } from "../core/pages.js";
import { search, searchEvents } from "../core/search.js";
import {
  closeSession,
  ensureSessionForExternal,
  getCurrentSession,
  getSession,
  recoverOpenSessions,
  regenerateSessionMarkdown,
  sessionStats,
  startSession,
} from "../core/sessions.js";
import {
  applyForget,
  computeImpact,
  excludedEventIds,
  listTombstones,
  restoreForget,
} from "../core/tombstones.js";
import { makeWorkspace } from "./helpers.js";

test("forget is a dry run by default, hides derived views, and restores cleanly", () => {
  const ws = makeWorkspace("fons-mnemosyne-forget-");
  try {
    const ledger = startSession(ws.config, { title: "Forget test" });
    const user = ledger.append("user.message", {
      text: "The secret launch code is alpha-42.",
    });
    const assistant = ledger.append("assistant.message", {
      text: "I recorded the alpha-42 launch code in the ledger.",
    });
    ledger.checkpoint("Secret recorded", "alpha-42 is the launch code.");
    ensurePagesForSession(ws.config, ledger.meta, { force: true });
    assert.ok(user && assistant);

    const from = ledger.events[0].ts_utc;
    const to = ledger.meta.last_event_at;
    const implicitDryRun = applyForget(ws.config, from, to);
    assert.equal(implicitDryRun.dryRun, true);
    assert.equal(listTombstones(ws.config).length, 0);

    const dryRun = applyForget(ws.config, from, to, {
      reason: "test dry run",
      dryRun: true,
    });
    assert.equal(dryRun.dryRun, true);
    assert.ok(dryRun.impact.events >= 4);
    assert.equal(listTombstones(ws.config).length, 0);

    const applied = applyForget(ws.config, from, to, {
      reason: "test forget",
      dryRun: false,
    });
    assert.equal(applied.manifest.status, "applied");
    assert.equal(listTombstones(ws.config).length, 1);
    assert.ok(excludedEventIds(ws.config).has(user.event_id));
    assert.ok(excludedEventIds(ws.config).has(assistant.event_id));

    assert.equal(search(ws.config, "alpha-42", { limit: 5 }).length, 0);
    const hiddenMarkdown = fs.readFileSync(
      sessionFile(ws.config, ledger.meta.id, "session.md"),
      "utf8",
    );
    assert.doesNotMatch(hiddenMarkdown, /alpha-42/);
    assert.doesNotMatch(hiddenMarkdown, /secret launch/i);

    const restored = restoreForget(ws.config, applied.manifest.id);
    assert.equal(restored.status, "restored");
    assert.equal(excludedEventIds(ws.config).size, 0);

    const hits = search(ws.config, "alpha-42", { limit: 5 });
    assert.ok(hits.length > 0);
    assert.ok(
      hits.some((hit) => (hit.page?.text ?? hit.snippet).includes("alpha-42")),
      "restored search should expose the original event again",
    );
    const visibleMarkdown = fs.readFileSync(
      sessionFile(ws.config, ledger.meta.id, "session.md"),
      "utf8",
    );
    assert.match(visibleMarkdown, /alpha-42/);
  } finally {
    ws.cleanup();
  }
});

test("forget dry runs do not rewrite metadata or repair a torn ledger tail", () => {
  const ws = makeWorkspace("fons-mnemosyne-forget-readonly-");
  try {
    const ledger = startSession(ws.config, { title: "Read-only forget preview" });
    ledger.append("user.message", { text: "read-only-preview-marker" });
    ensurePagesForSession(ws.config, ledger.meta, { force: true });
    const metaFile = sessionFile(ws.config, ledger.meta.id, "meta.json");
    const eventsFile = sessionFile(ws.config, ledger.meta.id, "events.jsonl");
    fs.appendFileSync(eventsFile, '{"torn":', "utf8");
    const eventsBefore = fs.readFileSync(eventsFile);
    const oldTime = new Date("2001-01-01T00:00:00.000Z");
    fs.utimesSync(metaFile, oldTime, oldTime);
    const metaMtimeBefore = fs.statSync(metaFile).mtimeMs;

    const preview = applyForget(
      ws.config,
      ledger.events[0].ts_utc,
      ledger.meta.last_event_at,
    );
    assert.equal(preview.dryRun, true);
    assert.ok(preview.impact.events >= 2);
    assert.equal(listTombstones(ws.config).length, 0);
    assert.equal(fs.statSync(metaFile).mtimeMs, metaMtimeBefore);
    assert.deepEqual(fs.readFileSync(eventsFile), eventsBefore);

    const applied = applyForget(
      ws.config,
      ledger.events[0].ts_utc,
      ledger.meta.last_event_at,
      { dryRun: false },
    );
    assert.equal(applied.dryRun, false);
    assert.equal(listTombstones(ws.config).length, 1);
    assert.doesNotMatch(fs.readFileSync(eventsFile, "utf8"), /"torn"/);
  } finally {
    ws.cleanup();
  }
});

test("forgotten events stay hidden across regeneration, recovery, export, and resume", () => {
  const ws = makeWorkspace("fons-mnemosyne-forget-views-");
  try {
    const ledger = startSession(ws.config, {
      title: "Partial forget",
      externalId: "opencode-partial-forget",
    });
    ledger.append("user.message", { text: "visible-before-marker" });
    const secret = ledger.append("user.message", {
      text: "Decision: use forgotten-token-xyz as the secret.",
    });
    const secretCheckpoint = ledger.checkpoint(
      "forgotten checkpoint",
      "forgotten-token-xyz summary",
    );
    ledger.append("assistant.message", { text: "visible-after-marker" });
    ensurePagesForSession(ws.config, ledger.meta, { force: true });
    recoverOpenSessions(ws.config, { sessionId: ledger.meta.id, force: true });
    const latestFile = path.join(ws.config.paths.recovery, "latest.md");
    assert.match(fs.readFileSync(latestFile, "utf8"), /forgotten-token-xyz/);
    assert.ok(secret && secretCheckpoint);
    const pagesFile = sessionFile(ws.config, ledger.meta.id, "pages.jsonl");
    const stalePages = fs.readFileSync(pagesFile);
    assert.match(stalePages.toString("utf8"), /forgotten-token-xyz/);

    const applied = applyForget(ws.config, secret.ts_utc, secretCheckpoint.ts_utc, {
      reason: "partial forget",
      dryRun: false,
    });
    assert.equal(applied.manifest.status, "applied");
    fs.writeFileSync(pagesFile, stalePages);
    regenerateSessionMarkdown(ws.config, ledger.meta.id);
    const recovery = recoverOpenSessions(ws.config, {
      sessionId: ledger.meta.id,
      force: true,
    });
    const recoveryFile = recovery[0].recovery_file;
    fs.rmSync(recoveryFile, { force: true });
    const resumed = ensureSessionForExternal(ws.config, "opencode-partial-forget");
    assert.equal(resumed.meta.id, ledger.meta.id);
    assert.ok(fs.existsSync(recoveryFile));

    fs.writeFileSync(
      sessionFile(ws.config, ledger.meta.id, "summary.md"),
      "forgotten-token-xyz stale derived summary",
      "utf8",
    );
    const markdown = sessionMarkdown(ws.config, ledger.meta.id);
    const jsonExport = exportSession(ws.config, ledger.meta.id, "json").content;
    const markdownExport = exportSession(ws.config, ledger.meta.id, "md").content;
    const overviewExport = exportSession(ws.config, undefined, "json").content;
    const recoveryMarkdown = fs.readFileSync(recoveryFile, "utf8");
    const latestMarkdown = fs.readFileSync(latestFile, "utf8");
    const cliShow = execFileSync(
      process.execPath,
      [
        fileURLToPath(new URL("../cli.js", import.meta.url)),
        "session",
        "show",
        "--session",
        ledger.meta.id,
        "--json",
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          FONS_MNEMOSYNE_WORKSPACE: ws.root,
          FONS_MNEMOSYNE_HOME: ws.config.dataRoot,
        },
        windowsHide: true,
      },
    );
    const stats = sessionStats(ws.config, ledger.meta);
    for (const view of [markdown, jsonExport, markdownExport, overviewExport, recoveryMarkdown, latestMarkdown, cliShow]) {
      assert.doesNotMatch(view, /forgotten-token-xyz/);
    }
    for (const view of [markdown, jsonExport, markdownExport, recoveryMarkdown, latestMarkdown, cliShow]) {
      assert.match(view, /visible-after-marker/);
    }
    assert.doesNotMatch(JSON.stringify(stats), /forgotten-token-xyz/);
    assert.doesNotMatch(
      JSON.stringify(getCurrentSession(ws.config)),
      /forgotten-token-xyz/,
      "the current-session meta must not expose a forgotten summary",
    );
    assert.equal(search(ws.config, "forgotten-token-xyz", { limit: 5 }).length, 0);
    assert.ok(search(ws.config, "visible-after-marker", { limit: 5 }).length > 0);
    assert.ok(
      search(ws.config, "visible-after-marker", { limit: 5, type: "page" }).some(
        (hit) => hit.page?.text.includes("visible-after-marker"),
      ),
      "rebuilt pages must remain visible after their previous page id is tombstoned",
    );
    assert.match(
      fs.readFileSync(sessionFile(ws.config, ledger.meta.id, "events.jsonl"), "utf8"),
      /forgotten-token-xyz/,
      "soft deletion must preserve the immutable ledger",
    );

    restoreForget(ws.config, applied.manifest.id);
    regenerateSessionMarkdown(ws.config, ledger.meta.id);
    recoverOpenSessions(ws.config, { sessionId: ledger.meta.id, force: true });
    assert.match(sessionMarkdown(ws.config, ledger.meta.id), /forgotten-token-xyz/);
    assert.match(fs.readFileSync(latestFile, "utf8"), /forgotten-token-xyz/);
    assert.match(
      exportSession(ws.config, ledger.meta.id, "json").content,
      /forgotten-token-xyz/,
    );
    assert.ok(search(ws.config, "forgotten-token-xyz", { limit: 5 }).length > 0);
  } finally {
    ws.cleanup();
  }
});

test("forget impact computes page ids from the current ledger, not a stale cache", () => {
  const ws = makeWorkspace("fons-mnemosyne-forget-impact-cache-");
  try {
    const ledger = startSession(ws.config, { title: "Forget impact cache" });
    ledger.append("user.message", { text: "impact-before-cache-marker" });
    ensurePagesForSession(ws.config, ledger.meta);
    const pagesFile = sessionFile(ws.config, ledger.meta.id, "pages.jsonl");
    const stalePages = fs.readFileSync(pagesFile);

    ledger.append("user.message", { text: "impact-after-cache-marker" });
    const currentPages = ensurePagesForSession(ws.config, ledger.meta, { force: true });
    fs.writeFileSync(pagesFile, stalePages);
    const impact = computeImpact(ws.config, ledger.meta.started_at, ledger.meta.last_event_at);
    assert.ok(impact.page_ids.includes(currentPages[0].id));
    assert.ok(!impact.page_ids.includes(JSON.parse(stalePages.toString("utf8").split("\n")[0]).id));
  } finally {
    ws.cleanup();
  }
});

test("disabled core forget and restore refuse all derived writes", () => {
  const ws = makeWorkspace("fons-mnemosyne-forget-disabled-core-");
  try {
    const ledger = startSession(ws.config, { title: "Disabled forget core" });
    const event = ledger.append("user.message", { text: "disabled-forget-canary" });
    assert.ok(event);
    const applied = applyForget(ws.config, event.ts_utc, event.ts_utc, { dryRun: false });
    const disabled = { ...ws.config, disabled: true };
    const before = listTombstones(ws.config);

    assert.throws(
      () => applyForget(disabled, event.ts_utc, event.ts_utc, { dryRun: false }),
      /Recording is disabled/,
    );
    assert.throws(
      () => restoreForget(disabled, applied.manifest.id),
      /Recording is disabled/,
    );
    assert.deepEqual(listTombstones(ws.config), before);
  } finally {
    ws.cleanup();
  }
});

test("failed forget manifest publication removes the manifest and restores visibility", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-forget-publish-rollback-");
  try {
    const ledger = startSession(ws.config, { title: "Forget publication rollback" });
    const event = ledger.append("user.message", { text: "forget-publish-rollback-marker" });
    assert.ok(event);
    const renameSync = fs.renameSync;
    let published = false;
    t.mock.method(fs, "renameSync", ((from: fs.PathLike, to: fs.PathLike) => {
      if (path.basename(String(to)).startsWith("del_")) {
        if (published) throw new Error("simulated forget manifest publication failure");
        const renamed = renameSync(from, to);
        published = true;
        throw new Error("simulated forget manifest publication failure");
      }
      return renameSync(from, to);
    }) as typeof fs.renameSync);

    assert.throws(
      () => applyForget(ws.config, event.ts_utc, event.ts_utc, { dryRun: false }),
      /simulated forget manifest publication failure/,
    );
    assert.equal(listTombstones(ws.config).length, 0);
    assert.ok(searchEvents(ws.config, "forget-publish-rollback-marker", { limit: 5 }).length > 0);
  } finally {
    ws.cleanup();
  }
});

test("failed restore manifest publication restores the applied manifest", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-restore-publish-rollback-");
  try {
    const ledger = startSession(ws.config, { title: "Restore publication rollback" });
    const event = ledger.append("user.message", { text: "restore-publish-rollback-marker" });
    assert.ok(event);
    const applied = applyForget(ws.config, event.ts_utc, event.ts_utc, { dryRun: false });
    const manifestPath = path.join(ws.config.paths.tombstones, `${applied.manifest.id}.json`);
    const appliedRaw = fs.readFileSync(manifestPath);
    const renameSync = fs.renameSync;
    let published = false;
    t.mock.method(fs, "renameSync", ((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === manifestPath) {
        if (published) throw new Error("simulated restore manifest publication failure");
        const renamed = renameSync(from, to);
        published = true;
        throw new Error("simulated restore manifest publication failure");
      }
      return renameSync(from, to);
    }) as typeof fs.renameSync);

    assert.throws(
      () => restoreForget(ws.config, applied.manifest.id),
      /simulated restore manifest publication failure/,
    );
    assert.equal(listTombstones(ws.config)[0].status, "applied");
    assert.deepEqual(fs.readFileSync(manifestPath), appliedRaw);
    assert.equal(searchEvents(ws.config, "restore-publish-rollback-marker", { limit: 5 }).length, 0);
  } finally {
    ws.cleanup();
  }
});

test("workspace forget hides sessions created after the impact snapshot", (t) => {
  const ws = makeWorkspace("fons-mnemosyne-forget-workspace-race-");
  try {
    const ledger = startSession(ws.config, { title: "Workspace forget race" });
    const event = ledger.append("user.message", { text: "workspace-forget-race-original" });
    assert.ok(event);
    const to = new Date(Date.parse(event.ts_utc) + 60_000).toISOString();
    const renameSync = fs.renameSync;
    let lateSessionId: string | undefined;
    t.mock.method(fs, "renameSync", ((from: fs.PathLike, toPath: fs.PathLike) => {
      if (path.basename(String(toPath)).startsWith("del_") && lateSessionId === undefined) {
        const late = startSession(ws.config, { title: "Late session" });
        lateSessionId = late.meta.id;
        late.append("user.message", { text: "workspace-forget-race-secret-canary" });
      }
      return renameSync(from, toPath);
    }) as typeof fs.renameSync);

    const applied = applyForget(ws.config, event.ts_utc, to, { dryRun: false });
    assert.ok(lateSessionId);
    assert.equal(applied.manifest.range_scope, "workspace");
    assert.equal(applied.manifest.session_ids.includes(lateSessionId), false);
    assert.equal(searchEvents(ws.config, "workspace-forget-race-secret-canary", { limit: 5 }).length, 0);
    assert.equal(search(ws.config, "workspace-forget-race-secret-canary", { limit: 5 }).length, 0);

    restoreForget(ws.config, applied.manifest.id);
    assert.ok(searchEvents(ws.config, "workspace-forget-race-secret-canary", { limit: 5 }).length > 0);
  } finally {
    ws.cleanup();
  }
});

test("close summaries and reasons follow tombstone visibility and restore", () => {
  const ws = makeWorkspace("fons-mnemosyne-forget-close-summary-");
  try {
    const ledger = startSession(ws.config, { title: "Close summary" });
    const forgotten = ledger.append("user.message", { text: "forgotten-before-close" });
    assert.ok(forgotten);
    closeSession(ws.config, ledger.meta.id, {
      summary: "close summary survives unrelated forget",
      reason: "close reason survives unrelated forget",
    });
    ensurePagesForSession(ws.config, ledger.meta, { force: true });
    const recoveryFile = path.join(ws.config.paths.recovery, `${ledger.meta.id}.md`);
    const latestFile = path.join(ws.config.paths.recovery, "latest.md");
    assert.deepEqual(recoverOpenSessions(ws.config, {
      sessionId: ledger.meta.id,
      force: true,
    }), []);
    assert.equal(fs.existsSync(recoveryFile), false);
    assert.equal(fs.existsSync(latestFile), false);

    const applied = applyForget(ws.config, forgotten.ts_utc, forgotten.ts_utc, {
      dryRun: false,
    });
    const hiddenJson = JSON.parse(
      exportSession(ws.config, ledger.meta.id, "json").content,
    ) as { session: { summary?: string; close_reason?: string } };
    assert.equal(hiddenJson.session.summary, "close summary survives unrelated forget");
    assert.equal(hiddenJson.session.close_reason, "close reason survives unrelated forget");
    assert.match(sessionMarkdown(ws.config, ledger.meta.id), /close summary survives/);
    assert.equal(fs.existsSync(recoveryFile), false);
    assert.deepEqual(recoverOpenSessions(ws.config, { force: true }), []);
    assert.equal(fs.existsSync(latestFile), false);

    restoreForget(ws.config, applied.manifest.id);
    const end = getSession(ws.config, ledger.meta.id).lastEvent("session.end");
    assert.ok(end);
    const hiddenEnd = applyForget(ws.config, end.ts_utc, end.ts_utc, { dryRun: false });
    const hiddenEndJson = JSON.parse(
      exportSession(ws.config, ledger.meta.id, "json").content,
    ) as { session: { summary?: string; close_reason?: string } };
    assert.equal(hiddenEndJson.session.summary, undefined);
    assert.equal(hiddenEndJson.session.close_reason, undefined);

    restoreForget(ws.config, hiddenEnd.manifest.id);
    const restoredJson = JSON.parse(
      exportSession(ws.config, ledger.meta.id, "json").content,
    ) as { session: { summary?: string; close_reason?: string } };
    assert.equal(restoredJson.session.summary, "close summary survives unrelated forget");
    assert.equal(restoredJson.session.close_reason, "close reason survives unrelated forget");
  } finally {
    ws.cleanup();
  }
});
