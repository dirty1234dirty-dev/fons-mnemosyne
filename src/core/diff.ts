export interface DiffResult {
  diff: string;
  additions: number;
  deletions: number;
  truncated: boolean;
}

type Op = { kind: "equal" | "insert" | "delete"; line: string };

/**
 * A dependency-free unified diff. It trims common prefix/suffix and uses an
 * LCS table for the changed middle. Very large changes fall back to a compact
 * replacement hunk so the recorder never stalls a coding session.
 */
export function unifiedDiff(
  before: string,
  after: string,
  file: string,
  context = 3,
  maxCells = 4_000_000,
): DiffResult {
  if (before === after) {
    return { diff: "", additions: 0, deletions: 0, truncated: false };
  }
  const a = splitLines(before);
  const b = splitLines(after);
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);
  const cells = (aMid.length + 1) * (bMid.length + 1);
  let ops: Op[];
  let truncated = false;
  if (cells > maxCells) {
    ops = [
      ...aMid.map((line) => ({ kind: "delete" as const, line })),
      ...bMid.map((line) => ({ kind: "insert" as const, line })),
    ];
    truncated = aMid.length + bMid.length > 400;
  } else {
    ops = lcsOps(aMid, bMid);
  }

  const fullOps: Op[] = [
    ...a.slice(0, prefix).map((line) => ({ kind: "equal" as const, line })),
    ...ops,
    ...a.slice(a.length - suffix).map((line) => ({ kind: "equal" as const, line })),
  ];

  let additions = 0;
  let deletions = 0;
  for (const op of fullOps) {
    if (op.kind === "insert") additions++;
    else if (op.kind === "delete") deletions++;
  }

  const hunks = buildHunks(fullOps, context);
  const header = `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n`;
  const body = hunks.join("\n");
  return { diff: header + body + (body.endsWith("\n") ? "" : "\n"), additions, deletions, truncated };
}

function splitLines(text: string): string[] {
  if (text === "") return [];
  return text.replace(/\r\n/g, "\n").split("\n");
}

function lcsOps(a: string[], b: string[]): Op[] {
  const n = a.length;
  const m = b.length;
  const width = m + 1;
  const dp = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * width + j] =
        a[i] === b[j]
          ? dp[(i + 1) * width + j + 1] + 1
          : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1]);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ kind: "equal", line: a[i] });
      i++;
      j++;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
      ops.push({ kind: "delete", line: a[i] });
      i++;
    } else {
      ops.push({ kind: "insert", line: b[j] });
      j++;
    }
  }
  while (i < n) {
    ops.push({ kind: "delete", line: a[i++] });
  }
  while (j < m) {
    ops.push({ kind: "insert", line: b[j++] });
  }
  return ops;
}

function buildHunks(ops: Op[], context: number): string[] {
  const changed = ops
    .map((op, index) => (op.kind === "equal" ? -1 : index))
    .filter((index) => index >= 0);
  if (!changed.length) return [];
  const ranges: Array<[number, number]> = [];
  let start = Math.max(0, changed[0] - context);
  let end = Math.min(ops.length - 1, changed[0] + context);
  for (const index of changed.slice(1)) {
    const nextStart = Math.max(0, index - context);
    if (nextStart <= end + 1) {
      end = Math.min(ops.length - 1, index + context);
    } else {
      ranges.push([start, end]);
      start = nextStart;
      end = Math.min(ops.length - 1, index + context);
    }
  }
  ranges.push([start, end]);

  const hunks: string[] = [];
  for (const [rangeStart, rangeEnd] of ranges) {
    let aLine = 1;
    let bLine = 1;
    for (let i = 0; i < rangeStart; i++) {
      if (ops[i].kind !== "insert") aLine++;
      if (ops[i].kind !== "delete") bLine++;
    }
    const slice = ops.slice(rangeStart, rangeEnd + 1);
    let aCount = 0;
    let bCount = 0;
    for (const op of slice) {
      if (op.kind !== "insert") aCount++;
      if (op.kind !== "delete") bCount++;
    }
    hunks.push(`@@ -${aLine},${aCount} +${bLine},${bCount} @@`);
    for (const op of slice) {
      const prefix = op.kind === "equal" ? " " : op.kind === "insert" ? "+" : "-";
      hunks.push(prefix + op.line);
    }
  }
  return hunks;
}

export function diffStats(diff: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) additions++;
    else if (line.startsWith("-")) deletions++;
  }
  return { additions, deletions };
}
