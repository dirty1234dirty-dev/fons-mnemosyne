import type { FonsConfig } from "./types.js";
import { readWorkspaceInfo } from "./config.js";
import { loadAllPages } from "./pages.js";
import { isPageVisible } from "./visibility.js";
import { listSessions } from "./sessions.js";
import { getCoreMemory } from "./search.js";
import { latestDocuments } from "./documents.js";
import { getAdaptationStatus } from "./adaptation.js";
import type { AdaptationStatusView } from "./adaptation.js";
import { truncate, unique } from "./util.js";

export interface ProfileDecision {
  text: string;
  page_id: string;
  event_ids: string[];
}

export interface ProfileBundle {
  schema: 1;
  generated_at: string;
  static: {
    workspace: { id: string; name: string; path: string };
    user: string;
    project: string;
    rules: string;
    adaptation: string;
  };
  dynamic: {
    active: string;
    adaptation: AdaptationStatusView;
    decisions: ProfileDecision[];
    open_loops: ProfileDecision[];
    recent_files: string[];
    documents: { count: number; spaces: string[] };
    sessions: { total: number; open: number; latest_id?: string };
  };
  sources: {
    core_files: string[];
    page_ids: string[];
    document_ids: string[];
  };
}

export function buildProfile(config: FonsConfig, options: { ensure?: boolean } = {}): ProfileBundle {
  const core = getCoreMemory(config);
  const read = (name: string): string => {
    return truncate(core[`${name}.md`] ?? "", 4000, "");
  };

  const pages = loadAllPages(config, { ensure: options.ensure ?? true }).filter((page) => isPageVisible(config, page));
  // loadAllPages returns newest first; the profile only needs the recent window.
  const recentPages = pages.slice(0, 20);
  const decisions: ProfileDecision[] = [];
  const openLoops: ProfileDecision[] = [];
  const recentFiles: string[] = [];
  const seenFiles = new Set<string>();
  for (const page of pages) {
    for (const point of page.key_points) {
      const entry = { text: point.text, page_id: page.id, event_ids: point.event_ids };
      if (point.kind === "decision") decisions.push(entry);
      else if (point.kind === "todo" || point.kind === "question") openLoops.push(entry);
    }
    for (let index = page.files.length - 1; index >= 0; index--) {
      const file = page.files[index];
      if (seenFiles.has(file)) continue;
      seenFiles.add(file);
      recentFiles.push(file);
      if (recentFiles.length >= 20) break;
    }
    if (recentFiles.length >= 20) break;
  }

  const docs = latestDocuments(config);
  const sessions = listSessions(config);
  const workspace = readWorkspaceInfo(config);

  return {
    schema: 1,
    generated_at: new Date().toISOString(),
    static: {
      workspace: { id: workspace.id, name: workspace.name, path: workspace.path },
      user: read("profile"),
      project: read("project"),
      rules: read("rules"),
      adaptation: read("adaptation"),
    },
    dynamic: {
      active: read("active"),
      adaptation: getAdaptationStatus(config),
      decisions: dedupeDecisions(decisions).reverse().slice(0, 20),
      open_loops: dedupeDecisions(openLoops).reverse().slice(0, 20),
      recent_files: recentFiles,
      documents: {
        count: docs.length,
        spaces: unique(docs.map((doc) => doc.space)).sort(),
      },
      sessions: {
        total: sessions.length,
        open: sessions.filter((session) => session.status === "open").length,
        latest_id: sessions[0]?.id,
      },
    },
    sources: {
      core_files: Object.keys(core).sort(),
      page_ids: recentPages.map((page) => page.id),
      document_ids: docs.slice(0, 20).map((doc) => doc.doc_id),
    },
  };
}

function dedupeDecisions(items: ProfileDecision[]): ProfileDecision[] {
  const seen = new Set<string>();
  const out: ProfileDecision[] = [];
  for (const item of items) {
    if (seen.has(item.text)) continue;
    seen.add(item.text);
    out.push(item);
  }
  return out;
}