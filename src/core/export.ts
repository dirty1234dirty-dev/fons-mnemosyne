import type { Page, SessionMeta, FonsConfig } from "./types.js";
import {
  getVerifiedSessionReadOnly,
  listVisibleSessions,
  maybeGetVerifiedSessionReadOnly,
} from "./sessions.js";
import { listPagesForSession, pageStats } from "./pages.js";
import { listSnapshots } from "./code.js";
import { listTombstones } from "./tombstones.js";
import { getCoreMemory } from "./search.js";
import { renderSessionMarkdown } from "./markdown.js";
import { sessionFile } from "./config.js";
import { formatLocal, readJsonl, truncate } from "./util.js";
import { visibleSessionView } from "./visibility.js";

export interface ExportResult {
  session_id?: string;
  format: "md" | "json";
  content: string;
  filename: string;
}

export function exportSession(
  config: FonsConfig,
  sessionId: string | undefined,
  format = "md",
): ExportResult {
  const normalized = format === "json" ? "json" : "md";
  if (!sessionId) {
    return exportOverview(config, normalized);
  }
  const ledger = getVerifiedSessionReadOnly(config, sessionId);
  const view = visibleSessionView(config, ledger);
  const pages = listPagesForSession(config, ledger.meta.id, { ensure: false });
  const fromMs = Date.parse(ledger.meta.started_at);
  const toMs = Date.parse(ledger.meta.ended_at ?? ledger.meta.last_event_at);
  const snapshots = listSnapshots(config, fromMs, toMs);
  const tombstones = listTombstones(config).filter((t) =>
    t.session_ids.includes(ledger.meta.id),
  );

  if (normalized === "md") {
    const content = renderSessionMarkdown(config, view.meta, view.events);
    return {
      session_id: ledger.meta.id,
      format: "md",
      content,
      filename: `${ledger.meta.id}.md`,
    };
  }

  const content = JSON.stringify(
    {
      schema: 1,
      exported_at: new Date().toISOString(),
      session: view.meta,
      events: view.events,
      pages,
      snapshots,
      tombstones,
    },
    null,
    2,
  );
  return {
    session_id: ledger.meta.id,
    format: "json",
    content: content + "\n",
    filename: `${ledger.meta.id}.json`,
  };
}

function exportOverview(config: FonsConfig, format: "md" | "json"): ExportResult {
  const sessions = listVisibleSessions(config);
  const pages = pageStats(config, { ensure: false });
  const core = getCoreMemory(config);
  const tombstones = listTombstones(config);
  const snapshots = listSnapshots(config);

  if (format === "json") {
    return {
      format: "json",
      filename: "fons-mnemosyne-overview.json",
      content:
        JSON.stringify(
          {
            schema: 1,
            exported_at: new Date().toISOString(),
            workspace: config.workspaceRoot,
            workspace_id: config.workspaceId,
            sessions,
            pages,
            core,
            tombstones,
            snapshots,
          },
          null,
          2,
        ) + "\n",
    };
  }

  const lines: string[] = [];
  lines.push("# Fons-Mnemosyne's overview");
  lines.push("");
  lines.push(`- Workspace: \`${config.workspaceRoot}\``);
  lines.push(`- Workspace ID: \`${config.workspaceId}\``);
  lines.push(`- Data root: \`${config.dataRoot}\``);
  lines.push(`- Exported: \`${new Date().toISOString()}\``);
  lines.push("");
  lines.push("## Sessions");
  lines.push("");
  if (!sessions.length) {
    lines.push("_No sessions._");
  } else {
    lines.push("| ID | Status | Started | Events | Title |");
    lines.push("| --- | --- | --- | ---: | --- |");
    for (const session of sessions) {
      lines.push(
        `| \`${session.id}\` | ${session.status} | ${formatLocal(
          session.started_at,
        )} | ${session.event_count} | ${escapeCell(session.title)} |`,
      );
    }
  }
  lines.push("");
  lines.push("## Pages");
  lines.push("");
  lines.push(`- Pages: ${pages.pages}`);
  lines.push(`- Tokens: ${pages.tokens}`);
  lines.push(`- Decisions: ${pages.decisions}`);
  lines.push(`- Open loops: ${pages.open_loops}`);
  lines.push("");
  lines.push("## Core memory");
  lines.push("");
  for (const [file, content] of Object.entries(core)) {
    lines.push(`### ${file}`);
    lines.push("");
    lines.push(truncate(content.trim(), 4000));
    lines.push("");
  }
  lines.push("## Deletions");
  lines.push("");
  if (!tombstones.length) {
    lines.push("_No deletion manifests._");
  } else {
    for (const tombstone of tombstones) {
      lines.push(
        `- \`${tombstone.id}\` · ${tombstone.status} · ${tombstone.from} → ${tombstone.to} · events=${tombstone.event_ids.length} pages=${tombstone.page_ids.length}`,
      );
    }
  }
  lines.push("");
  lines.push("## Code snapshots");
  lines.push("");
  if (!snapshots.length) {
    lines.push("_No snapshots._");
  } else {
    for (const snapshot of snapshots.slice(-20)) {
      lines.push(
        `- \`${snapshot.commit.slice(0, 12)}\` · ${snapshot.ts_utc} · ${snapshot.files.length} files · +${snapshot.additions}/-${snapshot.deletions}`,
      );
    }
  }
  lines.push("");
  return {
    format: "md",
    filename: "fons-mnemosyne-overview.md",
    content: lines.join("\n"),
  };
}

export function sessionMarkdown(config: FonsConfig, sessionId: string): string {
  const ledger = getVerifiedSessionReadOnly(config, sessionId);
  const view = visibleSessionView(config, ledger);
  return renderSessionMarkdown(config, view.meta, view.events);
}

export function sessionPages(config: FonsConfig, sessionId: string): Page[] {
  const meta = maybeGetVerifiedSessionReadOnly(config, sessionId)?.meta;
  if (!meta) return [];
  return listPagesForSession(config, meta.id, { ensure: false });
}

export function sessionSummaryLine(meta: SessionMeta): string {
  return `${meta.id} · ${meta.status} · ${formatLocal(meta.started_at)} · ${meta.title}`;
}

export function rawSessionEvents(config: FonsConfig, sessionId: string): unknown[] {
  getVerifiedSessionReadOnly(config, sessionId);
  return readJsonl(sessionFile(config, sessionId, "events.jsonl"));
}

function escapeCell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}
