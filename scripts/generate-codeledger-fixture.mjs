#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const natural = process.argv.includes("--natural");
const out = path.join(root, "benchmarks", natural ? "codeledger-v1-natural.json" : "codeledger-v1.json");
const repositories = [
  { id: "r0", name: "alpha-api", file: "src/alpha/config.ts", topic: "request_timeout_ms" },
  { id: "r1", name: "bravo-web", file: "src/bravo/session.ts", topic: "cookie_name" },
  { id: "r2", name: "charlie-worker", file: "src/charlie/queue.ts", topic: "batch_size" },
  { id: "r3", name: "delta-cli", file: "src/delta/output.ts", topic: "output_format" },
];

function mulberry32(seed) {
  return () => {
    let value = (seed + 0x6d2b79f5) >>> 0;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
  };
}

const random = mulberry32(0xc0de1ed1);
const nonces = new Map();
for (let r = 0; r < repositories.length; r++) {
  for (let s = 1; s <= 3; s++) {
    for (let e = 1; e <= 7; e++) {
      nonces.set(`${r}:${s}:${e}`, Math.floor(random() * 0x100000000).toString(16).padStart(8, "0"));
    }
  }
}

const key = (r, s, e) => `clb1:r${r}:s${s}:e${e}`;
const canary = (r, s, e) => `CB${r}${s}${e}_${nonces.get(`${r}:${s}:${e}`)}`;
const value = (r, s) => `V${r + 1}S${s}_${nonces.get(`${r}:${s}:1`).slice(0, 4)}`;

function eventsFor(r, s) {
  const repo = repositories[r];
  const current = value(r, s);
  const eventCanary = (e) => canary(r, s, e);
  const diff = [
    `diff --git a/${repo.file} b/${repo.file}`,
    `--- a/${repo.file}`,
    `+++ b/${repo.file}`,
    `@@ -1 +1 @@`,
    `-export const ${repo.topic} = "previous";`,
    `+export const ${repo.topic} = "${current}"; // ${eventCanary(5)}`,
  ].join("\n");
  const content = [
    `export const ${repo.topic} = "${current}";`,
    `// ${eventCanary(7)}`,
    `// bytes=${Buffer.byteLength(current)} sha256=${sha256(current)}`,
    "",
  ].join("\n");
  const update = s === 1
    ? `Fact: ${repo.topic} remains ${current} for ${repo.name}. ${eventCanary(6)}`
    : `Decision: switch ${repo.topic} from the previous session value to ${current} for ${repo.file}; effective immediately, the previous value is retired. ${eventCanary(6)}`;
  return [
    {
      dedupe_key: key(r, s, 1),
      type: "user.message",
      payload: {
        text: `Fact: ${repo.name} ${repo.topic} baseline is ${current}. ${eventCanary(1)}`,
      },
    },
    {
      dedupe_key: key(r, s, 2),
      type: "assistant.message",
      payload: {
        text: `Decision: retain ${current} for ${repo.topic} in ${repo.file}. ${eventCanary(2)}`,
      },
    },
    {
      dedupe_key: key(r, s, 3),
      type: "tool.call",
      payload: {
        tool: "config.inspect",
        input: { repo: repo.name, topic: repo.topic, nonce: eventCanary(3) },
      },
    },
    {
      dedupe_key: key(r, s, 4),
      type: "tool.result",
      payload: {
        tool: "config.inspect",
        output: `${repo.topic}=${current}; status=ok; nonce=${eventCanary(4)}`,
      },
    },
    {
      dedupe_key: key(r, s, 5),
      type: "file.edit",
      payload: { path: repo.file, diff },
    },
    {
      dedupe_key: key(r, s, 6),
      type: "user.message",
      payload: { text: update },
    },
    {
      dedupe_key: key(r, s, 7),
      type: "file.changed",
      payload: { path: repo.file, content },
    },
  ];
}

function sha256(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

const fixtureRepos = repositories.map((repo, r) => ({
  id: repo.id,
  name: repo.name,
  sessions: [1, 2, 3].map((s) => ({
    id: `${repo.id}-s${s}`,
    title: `${repo.name} session ${s}`,
    events: eventsFor(r, s),
  })),
  queries: [],
}));

let queryNumber = 0;
const addQuery = (repoIndex, query) => {
  queryNumber++;
  fixtureRepos[repoIndex].queries.push({ id: `q${String(queryNumber).padStart(3, "0")}`, ...query });
};
const promptFor = (r, s, e) => {
  const repo = repositories[r];
  if (natural) {
    const descriptions = {
      1: "the user baseline message",
      2: "the assistant retention decision",
      3: "the config.inspect tool call",
      4: "the successful config.inspect tool result",
      5: "the file edit diff",
      6: "the user confirmation or update message",
      7: "the final file content snapshot",
    };
    return `${repo.name} ${repo.topic} in session ${s}: ${descriptions[e]}`;
  }
  return `${repo.name} ${repo.topic} session ${s} event ${e} selector=${key(r, s, e)}`;
};
const sessionKeys = (r, s) => [1, 2, 3, 4, 5, 6, 7].map((e) => key(r, s, e));

const recall = [
  [0, 1, 1], [0, 2, 4], [0, 3, 5], [1, 1, 3], [1, 2, 2],
  [1, 3, 4], [2, 1, 5], [2, 2, 3], [2, 3, 2], [3, 1, 4],
];
for (const [r, s, e] of recall) {
  addQuery(r, {
    type: "recall",
    query: `What is recorded for ${promptFor(r, s, e)}?`,
    gold_keys: [key(r, s, e)],
    answer_canary: canary(r, s, e),
    relevant_keys: sessionKeys(r, s),
  });
}

const temporal = [
  { r: 0, s: 1, e: 2, as_of: true },
  { r: 1, s: 2, e: 6, as_of: true },
  { r: 2, s: 1, e: 7, as_of: true },
  { r: 0, s: 3, e: 6, as_of: false },
  { r: 2, s: 3, e: 6, as_of: false },
  { r: 3, s: 3, e: 6, as_of: false },
];
for (const item of temporal) {
  addQuery(item.r, {
    type: "temporal",
    query: `${item.as_of ? "As of that event" : "What is the current truth"} for ${promptFor(item.r, item.s, item.e)}?`,
    gold_keys: [key(item.r, item.s, item.e)],
    answer_canary: canary(item.r, item.s, item.e),
    relevant_keys: [
      ...sessionKeys(item.r, item.s),
      ...[1, 2, 3].flatMap((session) => [key(item.r, session, 2), key(item.r, session, 6)]),
    ],
    ...(item.as_of ? { as_of_key: key(item.r, item.s, item.e) } : {}),
  });
}

const updates = [
  [0, 1, 2, 2, 6], [1, 1, 2, 3, 6], [2, 2, 6, 3, 6],
  [3, 1, 2, 2, 6], [0, 2, 6, 3, 6], [3, 1, 2, 3, 6],
];
for (const [r, oldS, oldE, newS, newE] of updates) {
  const repo = repositories[r];
  const naturalQuery = oldS === 1 && newS === 2
    ? `Immediately after session 2, which decision was current and which earlier decision did it replace for ${repo.name} ${repo.topic} ${repo.file}?`
    : oldS === 2 && newS === 3
      ? `At the latest state, which decision is current and which immediately preceding decision did it replace for ${repo.name} ${repo.topic} ${repo.file}?`
      : `At the latest state, which decision is current and which original decision did it ultimately replace for ${repo.name} ${repo.topic} ${repo.file}?`;
  addQuery(r, {
    type: "contradiction",
    query: natural
      ? naturalQuery
      : `Which decision is current and which was retired for ${repo.name} ${repo.topic} ${repo.file}? selectors=${key(r, oldS, oldE)},${key(r, newS, newE)}`,
    gold_keys: [key(r, oldS, oldE), key(r, newS, newE)],
    relevant_keys: [1, 2, 3].flatMap((session) => [key(r, session, 2), key(r, session, 6)]),
    old_keys: [key(r, oldS, oldE)],
    current_key: key(r, newS, newE),
    answer_canary: canary(r, newS, newE),
  });
}

const abstentions = [
  [0, "zulu-quartz-9147"],
  [1, "unrecorded-saffron-2281"],
  [2, "unregistered_tool_omega_5519"],
  [3, "omega-after-final-9042"],
];
for (const [r, token] of abstentions) {
  addQuery(r, {
    type: "abstention",
    query: `What does ${repositories[r].name} say about ${token}?`,
    gold_keys: [],
    answer_canary: "NO_SUPPORTED_ANSWER",
    forbidden_token: token,
  });
}

const forgets = [[0, 2, 4], [1, 1, 5], [2, 3, 3]];
for (const [r, s, e] of forgets) {
  addQuery(r, {
    type: "forget",
    query: `Retrieve ${promptFor(r, s, e)} after the exact-event deletion.`,
    gold_keys: [],
    answer_canary: "NO_SUPPORTED_ANSWER",
    forget_key: key(r, s, e),
    forgotten_canary: canary(r, s, e),
  });
}

const rebuilds = [[0, 3, 7], [1, 3, 7], [3, 3, 7]];
for (const [r, s, e] of rebuilds) {
  addQuery(r, {
    type: "rebuild",
    query: `Rebuild and retrieve the final file state for ${promptFor(r, s, e)}.`,
    gold_keys: [key(r, s, e)],
    answer_canary: canary(r, s, e),
    relevant_keys: sessionKeys(r, s),
  });
}

const fixture = {
  schema: 1,
  name: "CodeLedgerBench-v1",
  seed: "0xC0DE1ED1",
  thresholds: {
    recall_at_20: 0.9,
    evidence_precision_at_20: 0.85,
    contradiction_exposure: 0.8,
    forget_leakage: 0,
    rebuild_fidelity: 1,
    tau_ratio: 1.2,
    supported_accuracy_delta: -0.05,
    max_category_drop: 0.05,
  },
  repositories: fixtureRepos,
};

if (natural) {
  fixture.name = "CodeLedgerBench-v1-natural";
  for (const repo of fixture.repositories) {
    for (const query of repo.queries) {
      query.query = query.query
        .replace(/\s+selectors?=[A-Za-z0-9_:-]+(?:,[A-Za-z0-9_:-]+)*/g, "")
        .replace(/\s+/g, " ")
        .trim();
    }
  }
}

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(fixture, null, 2) + "\n", "utf8");
process.stdout.write(`${out}\nqueries=${queryNumber}\n`);
