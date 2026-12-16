import type { Page, WorkType } from "./types.js";
import { clip, estimateTokens, unique } from "./util.js";
import { extractInsights } from "./insights.js";

export const WORK_TYPES: readonly WorkType[] = [
  "coding",
  "debugging",
  "planning",
  "research",
  "writing",
  "product",
  "operations",
  "data",
  "general",
] as const;

export const WORK_TYPE_LABELS: Record<WorkType, string> = {
  coding: "Coding",
  debugging: "Debugging",
  planning: "Planning & architecture",
  research: "Research & comparison",
  writing: "Writing & documentation",
  product: "Product catalog",
  operations: "Operations & deployment",
  data: "Data & analysis",
  general: "General conversation",
};

const WORK_TYPE_ALIASES: Record<string, WorkType> = {
  coding: "coding",
  code: "coding",
  dev: "coding",
  development: "coding",
  feature: "coding",
  debugging: "debugging",
  bug: "debugging",
  fix: "debugging",
  debug: "debugging",
  troubleshoot: "debugging",
  planning: "planning",
  plan: "planning",
  architecture: "planning",
  design: "planning",
  research: "research",
  compare: "research",
  analysis: "research",
  writing: "writing",
  write: "writing",
  docs: "writing",
  doc: "writing",
  documentation: "writing",
  product: "product",
  catalog: "product",
  commerce: "product",
  operations: "operations",
  ops: "operations",
  deploy: "operations",
  devops: "operations",
  data: "data",
  analytics: "data",
  general: "general",
  chat: "general",
};

type Rule = readonly [keyword: string, weight: number];

const RULES: Record<Exclude<WorkType, "general">, readonly Rule[]> = {
  coding: [
    ["source code", 3], ["unit test", 2], ["write code", 3], ["implement", 3],
    ["implementation", 3], ["refactor", 3], ["function", 2], ["class", 2],
    ["module", 2], ["api", 2], ["typescript", 3], ["javascript", 3],
    ["python", 2], ["rust", 2], ["golang", 2], ["compile", 2], ["npm", 2],
    ["git", 2], ["commit", 2], ["repository", 2], ["repo", 1], ["codebase", 3],
    ["程式碼", 3], ["程式", 2], ["代碼", 3], ["代码", 3], ["實作", 3],
    ["实现", 3], ["重構", 3], ["重构", 3], ["函式", 3], ["函數", 3],
    ["函数", 3], ["模組", 3], ["模块", 3], ["編譯", 2], ["编译", 2],
    ["建置", 2], ["构建", 2], ["開發", 2], ["开发", 2], ["新增功能", 3],
    ["變數", 2], ["变量", 2], ["介面", 2], ["接口", 2], ["類別", 2],
  ],
  debugging: [
    ["stack trace", 4], ["traceback", 4], ["segfault", 4], ["regression", 3],
    ["failing test", 3], ["tests failed", 3], ["exit code", 2], ["debug", 3],
    ["bug", 3], ["error", 2], ["exception", 3], ["crash", 3], ["panic", 3],
    ["broken", 2], ["fix", 2], ["fails", 2], ["failed", 2], ["failure", 2],
    ["報錯", 3], ["报错", 3], ["錯誤", 2], ["错误", 2], ["異常", 3],
    ["异常", 3], ["修復", 3], ["修复", 3], ["除錯", 3], ["调试", 3],
    ["崩潰", 3], ["崩溃", 3], ["當機", 3], ["死機", 3], ["失敗", 2],
    ["失败", 2], ["壞掉", 3], ["坏了", 3], ["無法執行", 3], ["无法运行", 3],
    ["排查", 3], ["重現", 2], ["重现", 2], ["測試失敗", 3], ["测试失败", 3],
  ],
  planning: [
    ["roadmap", 3], ["milestone", 3], ["architecture", 3], ["design", 2],
    ["strategy", 3], ["requirement", 2], ["breakdown", 2], ["schedule", 2],
    ["priority", 2], ["trade-off", 2], ["tradeoff", 2], ["plan", 2],
    ["planning", 3], ["spec", 2], ["架構", 3], ["架构", 3], ["規劃", 3],
    ["规划", 3], ["計畫", 3], ["计划", 3], ["設計", 2], ["设计", 2],
    ["藍圖", 3], ["蓝图", 3], ["里程碑", 3], ["排程", 2], ["優先級", 2],
    ["优先级", 2], ["需求", 2], ["拆分", 2], ["方案", 2], ["策略", 2],
    ["取捨", 2], ["取舍", 2],
  ],
  research: [
    ["research", 3], ["investigate", 3], ["comparison", 3], ["compare", 2],
    ["survey", 3], ["paper", 2], ["benchmark", 2], ["evaluate", 2],
    ["analysis", 2], ["analyze", 2], ["documentation", 2], ["docs", 1],
    ["研究", 3], ["調查", 3], ["调查", 3], ["比較", 2], ["比较", 2],
    ["文獻", 3], ["文献", 3], ["查資料", 3], ["查资料", 3], ["分析", 2],
    ["評估", 2], ["评估", 2], ["參考", 1], ["参考", 1], ["原理", 2],
    ["為什麼會", 1], ["为什么会", 1], ["深入了解", 2],
  ],
  writing: [
    ["README", 3], ["changelog", 3], ["announcement", 3], ["proofread", 3],
    ["copywriting", 3], ["translation", 2], ["translate", 2], ["rewrite", 2],
    ["article", 2], ["blog", 2], ["draft", 2], ["email", 2], ["summary", 1],
    ["撰寫", 3], ["撰写", 3], ["文章", 2], ["文案", 3], ["草稿", 2],
    ["翻譯", 3], ["翻译", 3], ["潤稿", 3], ["润稿", 3], ["改寫", 2],
    ["改写", 2], ["說明文件", 3], ["说明文档", 3], ["公告", 2],
    ["電子郵件", 2], ["邮件", 2], ["摘要", 1], ["校對", 3], ["校对", 3],
    ["部落格", 2], ["博客", 2],
  ],
  product: [
    ["customer service", 3], ["specification", 2], ["inventory", 3],
    ["variant", 2], ["catalog", 2], ["product", 2], ["pricing", 3],
    ["price", 2], ["sku", 3], ["brand", 2], ["客服", 3], ["商品", 3],
    ["產品", 3], ["产品", 3], ["規格", 3], ["规格", 3], ["價格", 2],
    ["价格", 2], ["售價", 3], ["售价", 3], ["庫存", 3], ["库存", 3],
    ["上架", 2], ["下架", 2], ["型號", 3], ["型号", 3], ["品牌", 2],
    ["目錄", 2], ["目录", 2], ["促銷", 2], ["促销", 2], ["訂單", 2],
    ["订单", 2],
  ],
  operations: [
    ["deployment", 3], ["deploy", 3], ["release", 2], ["kubernetes", 3],
    ["docker", 2], ["pipeline", 2], ["backup", 2], ["restore", 2],
    ["configure", 2], ["configuration", 2], ["monitor", 2], ["logging", 2],
    ["server", 2], ["nginx", 2], ["install", 1], ["setup", 1],
    ["部署", 3], ["上線", 3], ["上线", 3], ["發布", 2], ["发布", 2],
    ["伺服器", 3], ["服务器", 3], ["維運", 3], ["运维", 3], ["備份", 3],
    ["备份", 3], ["還原", 2], ["还原", 2], ["安裝", 2], ["安装", 2],
    ["環境", 1], ["环境", 1], ["設定", 1], ["设置", 1], ["監控", 2],
    ["监控", 2], ["日誌", 2], ["日志", 2], ["災難復原", 3], ["灾备", 3],
  ],
  data: [
    ["dataset", 3], ["data set", 3], ["database", 3], ["analytics", 3],
    ["statistics", 2], ["pandas", 3], ["csv", 3], ["sql", 3], ["etl", 3],
    ["schema", 2], ["query", 1], ["table", 1], ["report", 1],
    ["資料庫", 3], ["数据库", 3], ["資料集", 3], ["数据集", 3], ["表格", 2],
    ["查詢", 1], ["查询", 1], ["統計", 2], ["统计", 2], ["數據", 2],
    ["数据", 2], ["報表", 2], ["报表", 2], ["欄位", 2], ["字段", 2],
    ["索引", 1], ["聚合", 2],
  ],
};

export interface WorkTypeDetection {
  work_type: WorkType;
  confidence: number;
  reason: "empty" | "short" | "mixed" | "scored" | "fallback";
  signals: string[];
  scores: Partial<Record<WorkType, number>>;
}

const PRIORITY: Array<Exclude<WorkType, "general">> = [
  "debugging",
  "coding",
  "product",
  "data",
  "operations",
  "planning",
  "writing",
  "research",
];

function normalize(text: string): string {
  return text.normalize("NFKC").toLowerCase();
}

function hasCjk(text: string): boolean {
  return /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/.test(text);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function countKeyword(text: string, keyword: string): number {
  const target = normalize(keyword);
  if (!target) return 0;
  if (hasCjk(target)) {
    let count = 0;
    let index = text.indexOf(target);
    while (index >= 0 && count < 3) {
      count++;
      index = text.indexOf(target, index + target.length);
    }
    return count;
  }
  const body = target.split(/\s+/).map(escapeRegex).join("\\s+");
  const pattern = new RegExp(`(^|[^\\p{L}\\p{N}_])${body}([^\\p{L}\\p{N}_]|$)`, "gu");
  let count = 0;
  for (const _match of text.matchAll(pattern)) {
    count++;
    if (count >= 3) break;
  }
  return count;
}

export function detectWorkType(input: string): WorkTypeDetection {
  const text = normalize(input.trim());
  const scores: Partial<Record<WorkType, number>> = {};
  const signals: string[] = [];
  const empty: WorkTypeDetection = {
    work_type: "general",
    confidence: 0,
    reason: "empty",
    signals: [],
    scores,
  };
  if (!text) return empty;

  for (const type of PRIORITY) {
    let score = 0;
    for (const [keyword, weight] of RULES[type]) {
      const hits = countKeyword(text, keyword);
      if (!hits) continue;
      score += weight * Math.min(2, hits);
      if (signals.length < 8) signals.push(keyword);
    }
    if (score > 0) scores[type] = score;
  }

  if (/```/.test(text) || /\b(?:src|lib|test|tests)\/[\w./-]+/.test(text)) {
    scores.coding = (scores.coding ?? 0) + 2;
    signals.push("code block/path");
  }
  if (/\b[\w-]+\.(?:ts|tsx|js|jsx|py|rs|go|java|cs|css|html|json|ya?ml)\b/.test(text)) {
    scores.coding = (scores.coding ?? 0) + 2;
    signals.push("source file");
  }
  if (/traceback \(most recent|^\s*at\s+[\w.$]+\s*\(.*:\d+:\d+\)/m.test(text)) {
    scores.debugging = (scores.debugging ?? 0) + 4;
    signals.push("stack trace pattern");
  }
  if (/\b(?:npm|pnpm|yarn)\s+(?:test|run|install)|\b(?:pytest|cargo|go test|make)\b/.test(text)) {
    scores.coding = (scores.coding ?? 0) + 2;
    signals.push("build/test command");
  }
  if (/\b(?:docker|kubectl|systemctl|nginx)\b/.test(text)) {
    scores.operations = (scores.operations ?? 0) + 2;
    signals.push("infrastructure command");
  }

  const ranked = (Object.entries(scores) as Array<[WorkType, number]>).sort(
    (left, right) =>
      right[1] - left[1] ||
      PRIORITY.indexOf(left[0] as Exclude<WorkType, "general">) -
        PRIORITY.indexOf(right[0] as Exclude<WorkType, "general">),
  );
  const top = ranked[0];
  if (!top || top[1] < 3) {
    return { ...empty, reason: "fallback", scores };
  }
  const compact = text.replace(/\s+/g, "");
  if (compact.length < 8) return { ...empty, reason: "short", scores };
  if (compact.length < 16 && top[1] < 6) {
    return { ...empty, reason: "short", scores };
  }
  const second = ranked[1]?.[1] ?? 0;
  if (top[1] - second < 1 && top[1] < 6) {
    return { ...empty, reason: "mixed", scores };
  }
  const confidence = Math.min(1, top[1] / (top[1] + second + 1.5));
  return {
    work_type: top[0],
    confidence: Number(confidence.toFixed(3)),
    reason: confidence >= 0.5 ? "scored" : "mixed",
    signals: unique(signals).slice(0, 6),
    scores,
  };
}

export function workTypeLabel(type: WorkType | undefined): string {
  return type ? WORK_TYPE_LABELS[type] : WORK_TYPE_LABELS.general;
}

export function parseWorkTypeFilter(
  input: string | readonly string[] | WorkType | readonly WorkType[] | undefined,
): WorkType[] | undefined {
  if (input === undefined) return undefined;
  const raw = Array.isArray(input) ? input : String(input).split(/[\s,;]+/);
  const parsed: WorkType[] = [];
  for (const item of raw) {
    const value = String(item).trim().toLowerCase();
    if (!value) continue;
    const type = WORK_TYPE_ALIASES[value];
    if (!type) {
      throw new Error(
        `Unknown work type "${item}". Use: ${WORK_TYPES.join(", ")} (aliases: code, bug, plan, docs, ops, ...).`,
      );
    }
    parsed.push(type);
  }
  return parsed.length ? unique(parsed) : undefined;
}

export function inferPageWorkTypes(
  page: Pick<Page, "title" | "summary" | "text" | "work_type" | "work_types">,
): WorkType[] {
  if (page.work_types?.length) return page.work_types;
  if (page.work_type) return [page.work_type];
  const sample = `${page.title}\n${page.summary}\n${page.text.slice(0, 4000)}`;
  const detected = detectWorkType(sample);
  return detected.work_type === "general" ? ["general"] : [detected.work_type];
}

export function pageMatchesWorkTypes(
  page: Pick<Page, "title" | "summary" | "text" | "work_type" | "work_types">,
  filter: WorkType[] | undefined,
): boolean {
  if (!filter?.length) return true;
  return inferPageWorkTypes(page).some((type) => filter.includes(type));
}

export function eventMatchesWorkTypes(
  text: string,
  filter: WorkType[] | undefined,
  explicit?: WorkType,
): boolean {
  if (!filter?.length) return true;
  const types = explicit ? [explicit] : [detectWorkType(text).work_type];
  return types.some((type) => filter.includes(type));
}

export interface WorkSegmentItem {
  event_id: string;
  seq: number;
  type: string;
  ts_utc: string;
  text: string;
  files?: string[];
  commands?: string[];
  errors?: string[];
}

export interface WorkSegmentSummary {
  summary: string;
  key_points: string[];
  requests: string[];
  files: string[];
  commands: string[];
  errors: string[];
  tokens_before: number;
  tokens_after: number;
}

export function summarizeWorkSegment(
  items: WorkSegmentItem[],
  from: WorkType,
  to: WorkType,
  maxChars = 1600,
): WorkSegmentSummary {
  const tokensBefore = items.reduce((sum, item) => sum + estimateTokens(item.text), 0);
  const requests = unique(
    items
      .filter((item) => item.type === "user.message")
      .map((item) => clip(item.text.replace(/\s+/g, " ").trim(), 260))
      .filter(Boolean),
  ).slice(0, 5);
  const mergedText = items
    .map((item) => `${item.type}: ${item.text}`)
    .join("\n")
    .slice(0, 40_000);
  const insights = extractInsights(mergedText);
  const files = unique([
    ...items.flatMap((item) => item.files ?? []),
    ...insights.files,
  ]).slice(0, 20);
  const commands = unique([
    ...items.flatMap((item) => item.commands ?? []),
    ...insights.commands,
  ]).slice(0, 12);
  const errors = unique([
    ...items.flatMap((item) => item.errors ?? []),
    ...insights.errors,
  ]).slice(0, 8);
  const keyPoints = unique([
    ...requests.map((request) => `request: ${request}`),
    ...insights.decisions.map((item) => `decision: ${item}`),
    ...insights.todos.map((item) => `todo: ${item}`),
    ...errors.map((item) => `error: ${item}`),
    ...insights.questions.map((item) => `question: ${item}`),
  ])
    .map((item) => clip(item, 260))
    .slice(0, 14);

  const scope =
    from === to
      ? workTypeLabel(from)
      : `${workTypeLabel(from)} → ${workTypeLabel(to)}`;
  const lines = [
    `Deterministic segment summary · ${scope} · ${items.length} events · ~${tokensBefore} tokens before compression.`,
  ];
  if (requests.length) {
    lines.push(`Requests: ${requests.slice(0, 3).join(" | ")}`);
  }
  if (keyPoints.length) {
    lines.push(`Key points: ${keyPoints.slice(0, 6).join(" | ")}`);
  }
  if (files.length) lines.push(`Files: ${files.slice(0, 12).join(", ")}`);
  if (commands.length) lines.push(`Commands: ${commands.slice(0, 6).join(" | ")}`);
  if (errors.length) lines.push(`Errors: ${errors.slice(0, 4).join(" | ")}`);
  const footer =
    "Reversible: originals remain in this session's hash-chained ledger under the recorded event IDs.";
  let summary = lines.join("\n");
  const bodyBudget = Math.max(200, maxChars - footer.length - 1);
  if (summary.length > bodyBudget) summary = clip(summary, bodyBudget);
  summary = `${summary}\n${footer}`;
  return {
    summary,
    key_points: keyPoints,
    requests,
    files,
    commands,
    errors,
    tokens_before: tokensBefore,
    tokens_after: estimateTokens(summary),
  };
}
