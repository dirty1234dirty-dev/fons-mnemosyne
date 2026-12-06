import fs from "node:fs";
import path from "node:path";
import type { ImpactReport, SessionMeta, FonsConfig, Tombstone } from "./types.js";
import { atomicWriteJson, ensureDir, isWithin, newId, nowIso, parseTimeRange, readFileSnapshot, restoreFileSnapshot } from "./util.js";
import {
  findSessionsInRange,
  listSessions,
  maybeGetSession,
  maybeGetSessionReadOnly,
  recoverOpenSessions,
} from "./sessions.js";
import { assertRecordingEnabled } from "./ledger.js";
import { buildPagesForSession, ensurePagesForSession } from "./pages.js";
import { sessionFile } from "./config.js";
import { listSnapshots } from "./code.js";
import { renderRecoveryMarkdown, renderSessionMarkdown } from "./markdown.js";
import { eventPayloadRecord, listTombstones, visibleSessionView } from "./visibility.js";
import { discardDocumentIndex } from "./documents.js";
import { rebuildAdaptationCoreWithinLock, withAdaptationLock } from "./adaptation.js";

export {
  activeTombstones,
  excludedEventIds,
  excludedPageIds,
  filterEvents,
  isPageVisible,
  listTombstones,
  tombstoneSummary,
} from "./visibility.js";

export interface ForgetOptions {
  reason?: string;
  dryRun?: boolean;
  hard?: boolean;
  sessionId?: string;
}

export interface ForgetResult {
  manifest: Tombstone;
  impact: ImpactReport;
  dryRun: boolean;
}

export function computeImpact(
  config: FonsConfig,
  fromInput: string,
  toInput: string,
  options: { sessionId?: string } = {},
): ImpactReport {
  const range = parseTimeRange(fromInput, toInput);
  const sessions = options.sessionId
    ? [maybeGetSessionReadOnly(config, options.sessionId)?.meta].filter(
        (s): s is SessionMeta => Boolean(s),
      )
    : findSessionsInRange(config, range.fromMs, range.toMs);

  const eventIds = new Set<string>();
  const pageIds = new Set<string>();
  const sessionIds = new Set<string>();
  const files = new Set<string>();
  const warnings: string[] = [];
  let eventCount = 0;
  let pageCount = 0;

  for (const meta of sessions) {
    const ledger = maybeGetSessionReadOnly(config, meta.id);
    if (!ledger) continue;
    const inRange = ledger.events.filter((e) => isWithin(e.ts_utc, range.fromMs, range.toMs));
    if (!inRange.length) continue;
    sessionIds.add(meta.id);
    eventCount += inRange.length;
    for (const event of inRange) eventIds.add(event.event_id);

    const view = visibleSessionView(config, ledger);
    const pages = buildPagesForSession(config, view.meta, view.events);
    for (const page of pages) {
      const overlapsTime =
        Date.parse(page.start_ts) <= range.toMs && Date.parse(page.end_ts) >= range.fromMs;
      const intersectsEvents = page.event_ids.some((id) => eventIds.has(id));
      if (overlapsTime || intersectsEvents) {
        pageIds.add(page.id);
        pageCount++;
      }
    }

    for (const event of inRange) {
      const payload = eventPayloadRecord(config, event);
      if (event.type === "file.edit" || event.type === "file.changed") {
        const file = typeof payload?.path === "string" ? payload.path : undefined;
        if (file) files.add(file);
      }
      if (event.type === "code.snapshot" && Array.isArray(payload?.files)) {
        for (const file of payload.files) {
          if (typeof file === "string") files.add(file);
        }
      }
    }
    if (pages.some((p) => p.status === "active" && p.event_ids.some((id) => eventIds.has(id)))) {
      warnings.push(
        `Session ${meta.id} has pages that mix in-range and out-of-range events; pages will be rebuilt.`,
      );
    }
  }

  let codeSnapshots = 0;
  try {
    codeSnapshots = listSnapshots(config, range.fromMs, range.toMs).length;
  } catch {
    warnings.push("Could not read shadow Git snapshots; code impact is unknown.");
  }

  warnings.push(
    "Core memory has no per-line timestamps; it is withheld from derived views until each file is explicitly rewritten or this forget is restored.",
  );
  if (codeSnapshots) {
    warnings.push(
      "Shadow Git snapshots are not deleted by forget; use code restore/undo if the workspace files themselves must be reverted.",
    );
  }

  return {
    from: range.from,
    to: range.to,
    sessions: sessionIds.size,
    events: eventCount,
    pages: pageCount,
    files: files.size,
    code_snapshots: codeSnapshots,
    session_ids: [...sessionIds],
    page_ids: [...pageIds],
    event_ids: [...eventIds],
    warnings,
  };
}

export function applyForget(
  config: FonsConfig,
  fromInput: string,
  toInput: string,
  options: ForgetOptions = {},
): ForgetResult {
  let impact = computeImpact(config, fromInput, toInput, { sessionId: options.sessionId });
  const manifest: Tombstone = {
    schema: 1,
    id: newId("del"),
    created_at: nowIso(),
    from: impact.from,
    to: impact.to,
    reason: options.reason,
    range_scope: options.sessionId ? "session" : "workspace",
    session_ids: impact.session_ids,
    event_ids: impact.event_ids,
    page_ids: impact.page_ids,
    status: "applied",
    hard: Boolean(options.hard),
    impact,
  };

  if (options.dryRun ?? true) {
    return { manifest, impact, dryRun: true };
  }

  assertRecordingEnabled(config);
  ensureDir(config.paths.tombstones);
  withAdaptationLock(config, () => {
    impact = computeImpact(config, fromInput, toInput, { sessionId: options.sessionId });
    manifest.session_ids = impact.session_ids;
    manifest.event_ids = impact.event_ids;
    manifest.page_ids = impact.page_ids;
    manifest.impact = impact;
    const manifestFile = path.join(config.paths.tombstones, `${manifest.id}.json`);
    try {
      atomicWriteJson(manifestFile, manifest);
      rebuildPages(config, impact.session_ids);
      rebuildAdaptationCoreWithinLock(config);
      discardDocumentIndex(config);
    } catch (error) {
      try {
        restoreFileSnapshot(manifestFile, undefined);
        rebuildPages(config, impact.session_ids);
        rebuildAdaptationCoreWithinLock(config);
        discardDocumentIndex(config);
      } catch {
        // Preserve the original forget error if storage also rejects rollback.
      }
      throw error;
    }
  });
  return { manifest, impact, dryRun: false };
}

export function restoreForget(config: FonsConfig, manifestId: string): Tombstone {
  assertRecordingEnabled(config);
  return withAdaptationLock(config, () => {
    const file = path.join(config.paths.tombstones, `${manifestId}.json`);
    const manifest = listTombstones(config).find((item) => item.id === manifestId);
    if (!manifest) throw new Error(`Deletion manifest not found: ${manifestId}`);
    const previousManifest = readFileSnapshot(file);
    const wasRestored = manifest.status === "restored";
    try {
      if (!wasRestored) {
        manifest.status = "restored";
        manifest.restored_at = nowIso();
        atomicWriteJson(file, manifest);
      }
      rebuildAdaptationCoreWithinLock(config);
      rebuildPages(config, manifest.session_ids);
      discardDocumentIndex(config);
    } catch (error) {
      if (!wasRestored) {
        try {
          restoreFileSnapshot(file, previousManifest);
          rebuildAdaptationCoreWithinLock(config);
          rebuildPages(config, manifest.session_ids);
          discardDocumentIndex(config);
        } catch {
          // Preserve the original restore error if storage also rejects rollback.
        }
      }
      throw error;
    }
    return manifest;
  });
}

export function rebuildPages(config: FonsConfig, sessionIds: string[]): void {
  assertRecordingEnabled(config);
  for (const sessionId of new Set(sessionIds)) {
    const ledger = maybeGetSession(config, sessionId);
    if (!ledger) continue;
    ensurePagesForSession(config, ledger.meta, { force: true });
    const current = maybeGetSession(config, sessionId);
    if (!current) continue;
    const view = visibleSessionView(config, current);

    const derivedSummary = view.meta.summary;
    fs.writeFileSync(
      sessionFile(config, sessionId, "session.md"),
      renderSessionMarkdown(config, view.meta, view.events),
      "utf8",
    );
    if (view.meta.status === "closed") {
      try {
        fs.rmSync(path.join(config.paths.recovery, `${sessionId}.md`), { force: true });
      } catch {
        // A stale recovery file is filtered again by the next recovery pass.
      }
    } else {
      fs.writeFileSync(
        path.join(config.paths.recovery, `${sessionId}.md`),
        renderRecoveryMarkdown(config, view.meta, view.events, { stale: true }),
        "utf8",
      );
    }

    const summaryFile = sessionFile(config, sessionId, "summary.md");
    if (derivedSummary) {
      fs.writeFileSync(summaryFile, derivedSummary, "utf8");
    } else {
      try {
        fs.rmSync(summaryFile, { force: true });
      } catch {
        // ignore
      }
    }
  }
  recoverOpenSessions(config, { force: true });
}

export function allSessionsForImpact(config: FonsConfig): SessionMeta[] {
  return listSessions(config);
}
