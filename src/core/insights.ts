import { unique, truncate } from "./util.js";

export interface Insights {
  decisions: string[];
  todos: string[];
  errors: string[];
  files: string[];
  commands: string[];
  questions: string[];
  facts: string[];
}

const DECISION_CUES = [
  "决定",
  "決定",
  "采用",
  "採用",
  "选择",
  "選擇",
  "结论",
  "結論",
  "方案是",
  "方案為",
  "we will",
  "we'll",
  "decided",
  "decision",
  "use ",
  "switch to",
  "approach",
  "chosen",
  "let's use",
  "i will use",
];

const TODO_CUES = [
  "todo",
  "待办",
  "待辦",
  "下一步",
  "next step",
  "follow up",
  "remaining",
  "尚未",
  "未完成",
  "fixme",
  "open question",
  "需要",
  "still need",
  "not yet",
  "pending",
];

const ERROR_CUES = [
  "error",
  "failed",
  "failure",
  "exception",
  "bug",
  "错误",
  "錯誤",
  "失敗",
  "失败",
  "异常",
  "異常",
  "cannot",
  "unable",
  "crash",
  "panic",
];

const QUESTION_CUES = ["?", "？", "how ", "why ", "what ", "是否", "如何", "為什麼", "为什么", "能否"];

const COMMAND_RE =
  /^(?:\$\s*)?(?:npm|pnpm|yarn|bun|npx|node|python|python3|pip|uv|git|go|cargo|rustc|dotnet|mvn|gradle|pytest|vitest|jest|docker|kubectl|terraform|make)\b/;

const FILE_RE =
  /(?:^|[\s`'"(（[：:])((?:[A-Za-z]:[\\/]|\/|\.{1,2}\/)?[\w@（）()[\].\/\\-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|swift|cs|cpp|c|h|hpp|rb|php|sh|ps1|sql|md|json|jsonc|ya?ml|toml|ini|env|css|scss|html|vue|svelte|xml|gradle|lock))(?=$|[\s`'")）\]，。.;,:])/g;
const SPACED_FILE_RE =
  /(?:^|[\s`'"(（[：:])((?:[A-Za-z]:[\\/]|\/|\.{1,2}\/|[\w@.-]+[\\/])[^`'"\n()]*?\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|swift|cs|cpp|c|h|hpp|rb|php|sh|ps1|sql|md|json|jsonc|ya?ml|toml|ini|env|css|scss|html|vue|svelte|xml|gradle|lock))(?=$|[\s`'")）\]，。.;,:])/g;
const QUOTED_FILE_RE = /`([^`\n]+)`|"([^"\n]+)"|'([^'\n]+)'/g;
const FILE_SUFFIX_RE =
  /\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|swift|cs|cpp|c|h|hpp|rb|php|sh|ps1|sql|md|json|jsonc|ya?ml|toml|ini|env|css|scss|html|vue|svelte|xml|gradle|lock)$/i;

export function normalizeFilePath(file: string): string {
  return file.trim().replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
}

function extractFilePaths(text: string): string[] {
  const files: string[] = [];
  const add = (value: string | undefined): void => {
    const file = value?.trim().replace(/[，,；;。]+$/, "");
    if (file && FILE_SUFFIX_RE.test(file)) files.push(file);
  };
  for (const match of text.matchAll(QUOTED_FILE_RE)) {
    add(match[1] ?? match[2] ?? match[3]);
  }
  for (const match of text.matchAll(SPACED_FILE_RE)) {
    add(match[1]);
  }
  for (const match of text.matchAll(FILE_RE)) {
    const file = match[1]?.trim();
    if (!file || file.length <= 2) continue;
    const normalized = normalizeFilePath(file);
    if (files.some((existing) => normalizeFilePath(existing).includes(normalized))) continue;
    add(file);
  }
  return unique(files).slice(0, 50);
}

const URL_RE = /\bhttps?:\/\/[^\s)\]}>"']+/g;

export function extractInsights(
  text: string,
  maxLineChars = 500,
  options: { allClaims?: boolean } = {},
): Insights {
  const decisions: string[] = [];
  const todos: string[] = [];
  const errors: string[] = [];
  const files: string[] = [];
  const commands: string[] = [];
  const questions: string[] = [];
  const facts: string[] = [];

  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = cleanLine(rawLine);
    if (!line || line.length < 4) continue;
    const lower = line.toLowerCase();
    const clipped = truncate(line, maxLineChars);

    if (DECISION_CUES.some((cue) => lower.includes(cue))) decisions.push(clipped);
    if (TODO_CUES.some((cue) => lower.includes(cue))) todos.push(clipped);
    if (ERROR_CUES.some((cue) => lower.includes(cue))) errors.push(clipped);
    if (QUESTION_CUES.some((cue) => lower.includes(cue))) questions.push(clipped);
    if (COMMAND_RE.test(line)) commands.push(clipped);
    if (looksLikeFact(line)) facts.push(clipped);

    files.push(...extractFilePaths(line));
  }

  for (const match of text.matchAll(URL_RE)) {
    if (match[0]) facts.push(match[0]);
  }

  return {
    decisions: unique(decisions).slice(0, options.allClaims ? undefined : 20),
    todos: unique(todos).slice(0, 20),
    errors: unique(errors).slice(0, 20),
    files: unique(files).slice(0, 50),
    commands: unique(commands).slice(0, 20),
    questions: unique(questions).slice(0, 20),
    facts: unique(facts).slice(0, options.allClaims ? undefined : 30),
  };
}

function looksLikeFact(line: string): boolean {
  const lower = line.toLowerCase();
  return (
    /\b(is|are|was|were|uses|使用|是|為|位于|位於|版本|version|depends|requires)\b/.test(lower) &&
    line.length >= 12
  );
}

function cleanLine(line: string): string {
  return line
    .trim()
    .replace(/^[-*+]\s+/, "")
    .replace(/^\d+[.)]\s+/, "")
    .replace(/^>\s*/, "")
    .replace(/^#+\s*/, "")
    .replace(/\*\*/g, "")
    .replace(/`/g, "")
    .trim();
}

export function extractTitle(text: string, fallback: string): string {
  for (const line of text.split(/\r?\n/)) {
    const cleaned = cleanLine(line);
    if (cleaned.length >= 3) {
      return cleaned.length > 90 ? `${cleaned.slice(0, 88).trimEnd()}…` : cleaned;
    }
  }
  return fallback;
}

export function extractEntities(text: string): string[] {
  const entities: string[] = [];
  for (const match of text.matchAll(URL_RE)) {
    if (match[0]) entities.push(match[0]);
  }
  for (const file of extractFilePaths(text)) entities.push(file);
  for (const match of text.matchAll(/\b[A-Z][A-Za-z0-9_]{2,}\b/g)) {
    entities.push(match[0]);
  }
  for (const match of text.matchAll(/`([^`\n]{2,80})`/g)) {
    if (match[1]) entities.push(match[1]);
  }
  for (const match of text.matchAll(/@([A-Za-z0-9_-]{2,40})/g)) {
    if (match[1]) entities.push(`@${match[1]}`);
  }
  return unique(entities).slice(0, 40);
}

const STOPWORDS = new Set(
  (
    "the a an and or but if then else for while of to in on at by with from as is are was were be been being " +
    "this that these those it its it's we you they he she i me my mine our ours us your yours their theirs him her them " +
    "not no yes do does did done can could should would will may might must have has had use using used get got make made " +
    "into about over under than too very just also more most less least " +
    "what which who whom whose when where why how whether " +
    "please tell show give find help need want like let lets " +
    "there here all any some each every other another such own same so than then once only again further " +
    "am being having been will shall would can't cannot don't doesn't didn't isn't aren't wasn't weren't " +
    "hello hi thanks thank ok okay yeah sure right"
  ).split(/\s+/),
);

export function keywordTokens(text: string): string[] {
  const tokens: string[] = [];
  const lower = text.toLowerCase();
  for (const match of lower.matchAll(/[a-z0-9_][a-z0-9_.-]{1,48}/g)) {
    const token = match[0].replace(/[.]+$/, "");
    if (token.length >= 2 && !STOPWORDS.has(token)) tokens.push(token);
  }
  for (const match of text.matchAll(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/g)) {
    const run = match[0];
    if (run.length === 1) {
      tokens.push(run);
    } else {
      for (let i = 0; i < run.length - 1; i++) {
        tokens.push(run.slice(i, i + 2));
      }
    }
  }
  return tokens;
}

// Light English stemming so queries like "deploying" match "deployed"/"deploy"
// without changing CJK bigram tokens or code identifiers.
export function normalizeSearchToken(token: string): string {
  if (!/^[a-z]+$/.test(token) || token.length < 4) return token;
  let stem = token;
  if (stem.endsWith("ies") && stem.length > 4) stem = `${stem.slice(0, -3)}y`;
  else if (stem.endsWith("sses")) stem = stem.slice(0, -2);
  else if (stem.endsWith("ing") && stem.length > 5) stem = stem.slice(0, -3);
  else if (stem.endsWith("ed") && stem.length > 4) stem = stem.slice(0, -2);
  else if (stem.endsWith("es") && stem.length > 4) stem = stem.slice(0, -2);
  else if (stem.endsWith("s") && !stem.endsWith("ss") && stem.length > 3) stem = stem.slice(0, -1);
  if (stem.length > 4 && stem.endsWith("e")) stem = stem.slice(0, -1);
  if (stem.length > 3 && /([b-df-hj-np-tv-z])\1$/.test(stem)) stem = stem.slice(0, -1);
  return stem;
}

// Retrieval tokens: keyword tokens plus normalized forms and compound parts
// (file names, dotted identifiers), so a query for "search" still matches
// "search.ts" while substring accidents like "cat" in "category" do not.
export function searchTokens(text: string): string[] {
  const out: string[] = [];
  for (const token of keywordTokens(text)) {
    out.push(normalizeSearchToken(token));
    if (/[._-]/.test(token)) {
      for (const part of token.split(/[._-]+/)) {
        if (part.length >= 2) out.push(normalizeSearchToken(part));
      }
    }
  }
  return out;
}

export function scoreImportance(insights: Insights, text: string): number {
  const raw =
    0.25 +
    Math.min(0.3, insights.decisions.length * 0.06) +
    Math.min(0.2, insights.todos.length * 0.04) +
    Math.min(0.15, insights.errors.length * 0.05) +
    Math.min(0.1, insights.files.length * 0.02) +
    Math.min(0.1, text.length / 20_000);
  return Math.max(0, Math.min(1, Number(raw.toFixed(3))));
}

export function summarizeInsights(insights: Insights, fallbackText: string): string {
  const parts: string[] = [];
  if (insights.decisions.length) parts.push(`Decisions: ${insights.decisions.slice(0, 3).join("; ")}`);
  if (insights.todos.length) parts.push(`Open loops: ${insights.todos.slice(0, 3).join("; ")}`);
  if (insights.errors.length) parts.push(`Errors: ${insights.errors.slice(0, 2).join("; ")}`);
  if (insights.files.length) parts.push(`Files: ${insights.files.slice(0, 5).join(", ")}`);
  if (!parts.length) return truncate(fallbackText.replace(/\s+/g, " ").trim(), 400);
  return truncate(parts.join(" · "), 800);
}
