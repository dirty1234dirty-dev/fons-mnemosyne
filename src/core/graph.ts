import type { FonsConfig } from "./types.js";
import type { SessionLedger } from "./ledger.js";
import { getVerifiedSessionReadOnly, listSessions } from "./sessions.js";
import { loadAllPages } from "./pages.js";
import { eventPayloadRecord, filterEvents, isPageVisible } from "./visibility.js";
import { latestDocuments } from "./documents.js";
import { sha256, unique } from "./util.js";

export type GraphNodeKind = "session" | "file" | "decision" | "document";
export type GraphEdgeKind = "touched" | "decided" | "ingested";

export interface GraphNode {
  id: string;
  kind: GraphNodeKind;
  label: string;
  first_seen: string;
  last_seen: string;
  source_event_ids: string[];
}

export interface GraphEdge {
  from: string;
  to: string;
  kind: GraphEdgeKind;
  ts: string;
  event_id: string;
  session_id: string;
}

export interface GraphBundle {
  schema: 1;
  generated_at: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  node_counts: Record<string, number>;
  edge_counts: Record<string, number>;
  truncated: boolean;
}

const MAX_SOURCE_IDS = 20;

export function buildGraph(
  config: FonsConfig,
  options: { limit?: number; edgeLimit?: number; ensure?: boolean } = {},
): GraphBundle {
  const limit = Math.max(1, options.limit ?? 200);
  const edgeLimit = Math.max(1, options.edgeLimit ?? Math.min(2000, limit * 4));
  const nodes = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];
  const edgeSeen = new Set<string>();
  let truncated = false;

  const addNode = (
    id: string,
    kind: GraphNodeKind,
    label: string,
    ts: string,
    eventId?: string,
  ): boolean => {
    const existing = nodes.get(id);
    if (existing) {
      if (ts < existing.first_seen) existing.first_seen = ts;
      if (ts > existing.last_seen) existing.last_seen = ts;
      if (eventId && existing.source_event_ids.length < MAX_SOURCE_IDS && !existing.source_event_ids.includes(eventId)) {
        existing.source_event_ids.push(eventId);
      }
      return true;
    }
    if (nodes.size >= limit) {
      truncated = true;
      return false;
    }
    nodes.set(id, {
      id,
      kind,
      label,
      first_seen: ts,
      last_seen: ts,
      source_event_ids: eventId ? [eventId] : [],
    });
    return true;
  };

  const addEdge = (edge: GraphEdge): void => {
    if (!nodes.has(edge.from) || !nodes.has(edge.to)) {
      truncated = true;
      return;
    }
    const key = `${edge.from}\u0000${edge.to}\u0000${edge.kind}\u0000${edge.event_id}`;
    if (edgeSeen.has(key)) return;
    if (edges.length >= edgeLimit) {
      truncated = true;
      return;
    }
    edgeSeen.add(key);
    edges.push(edge);
  };

  const sessions = [...listSessions(config)].sort(
    (a, b) => Date.parse(b.started_at) - Date.parse(a.started_at),
  );
  const docsBySession = new Map<string, ReturnType<typeof latestDocuments>>();
  for (const doc of latestDocuments(config)) {
    const list = docsBySession.get(doc.session_id) ?? [];
    list.push(doc);
    docsBySession.set(doc.session_id, list);
  }
  for (const meta of sessions) {
    let ledger: SessionLedger;
    try {
      ledger = getVerifiedSessionReadOnly(config, meta.id);
    } catch (error) {
      throw new Error(
        `Cannot build graph: session ${meta.id} failed verification: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    const events = filterEvents(config, ledger.events);
    if (!events.length) continue;
    const first = events[0].ts_utc;
    const last = events[events.length - 1].ts_utc;
    const sessionNode = `session:${meta.id}`;
    if (!addNode(sessionNode, "session", meta.title || meta.id, first)) continue;

    for (const event of events) {
      if (event.type !== "file.edit" && event.type !== "file.changed") continue;
      const payload = eventPayloadRecord(config, event);
      const file = typeof payload.path === "string" ? payload.path.trim() : "";
      if (!file) continue;
      const fileNode = `file:${file}`;
      if (!addNode(fileNode, "file", file, event.ts_utc, event.event_id)) continue;
      addEdge({
        from: sessionNode,
        to: fileNode,
        kind: "touched",
        ts: event.ts_utc,
        event_id: event.event_id,
        session_id: meta.id,
      });
    }

    const docs = docsBySession.get(meta.id) ?? [];
    for (const doc of docs) {
      const docNode = `document:${doc.doc_id}`;
      if (!addNode(docNode, "document", doc.name, doc.ts_utc, doc.event_id)) continue;
      addEdge({
        from: sessionNode,
        to: docNode,
        kind: "ingested",
        ts: doc.ts_utc,
        event_id: doc.event_id,
        session_id: meta.id,
      });
    }
  }

  const pages = loadAllPages(config, { ensure: options.ensure ?? true }).filter((page) => isPageVisible(config, page));
  for (const page of pages) {
    const sessionNode = `session:${page.session_id}`;
    if (!nodes.has(sessionNode)) continue;
    for (const point of page.key_points) {
      if (point.kind !== "decision") continue;
      const decisionNode = `decision:${sha256(point.text).slice(0, 12)}`;
      if (!addNode(decisionNode, "decision", point.text.slice(0, 200), page.end_ts, point.event_ids[0])) continue;
      addEdge({
        from: sessionNode,
        to: decisionNode,
        kind: "decided",
        ts: page.end_ts,
        event_id: point.event_ids[0] ?? page.event_ids[0] ?? "",
        session_id: page.session_id,
      });
    }
  }

  const nodeCounts: Record<string, number> = {};
  for (const node of nodes.values()) nodeCounts[node.kind] = (nodeCounts[node.kind] ?? 0) + 1;
  const edgeCounts: Record<string, number> = {};
  for (const edge of edges) edgeCounts[edge.kind] = (edgeCounts[edge.kind] ?? 0) + 1;

  return {
    schema: 1,
    generated_at: new Date().toISOString(),
    nodes: [...nodes.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.label.localeCompare(b.label)),
    edges: edges.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts)),
    node_counts: nodeCounts,
    edge_counts: edgeCounts,
    truncated,
  };
}

export function graphStats(config: FonsConfig): { nodes: number; edges: number; kinds: string[] } {
  const graph = buildGraph(config, { limit: 5000, edgeLimit: 20000 });
  return {
    nodes: graph.nodes.length,
    edges: graph.edges.length,
    kinds: unique(graph.nodes.map((node) => node.kind)).sort(),
  };
}