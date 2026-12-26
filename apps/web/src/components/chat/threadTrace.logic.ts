import {
  orchestrationV2RunWorkStartedAt,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import type { TurnRequestTokenUsage, TurnTokenUsage } from "@t3tools/contracts/providerRuntime";
import type { UsageModelPriceOverride } from "@t3tools/contracts/settings";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import * as DateTime from "effect/DateTime";
import { mSource, msg } from "gt-react";

import { formatWorkspaceRelativePath } from "../../filePathDisplay";
import type { MessageResolver } from "../../i18n/messages";

/** The environment's per-model prices, in USD per million tokens, keyed by native model id. */
export type TracePrices = Readonly<Record<string, UsageModelPriceOverride>>;

export type TraceMeasure = "time" | "tokens" | "cost";

export type TraceRowKind = "turn" | "step" | "subagent";

/** What a step spent its time on, for coloring; `model` is turn time no step covers. */
export type TraceCategory =
  | "model"
  | "reasoning"
  | "response"
  | "command"
  | "edit"
  | "search"
  | "tool"
  | "subagent"
  | "waiting"
  | "idle"
  | "other";

/** A turn's tokens (or their price) split the way providers bill them. */
export interface TraceUsageParts {
  readonly cacheRead: number;
  readonly freshInput: number;
  readonly cacheWrite: number;
  readonly output: number;
}

export interface TraceTimePart {
  readonly category: TraceCategory;
  readonly ms: number;
  readonly count: number;
}

/** One model request inside a turn: the unit providers actually bill. */
export interface TraceRequest {
  readonly id: string;
  readonly model: string;
  readonly atMs: number | null;
  readonly usage: TraceUsageParts;
  readonly tokens: number;
  readonly costUsd: number | null;
  /** Price by billing kind; null when the model has no known price. */
  readonly costParts: TraceUsageParts | null;
  readonly tools: readonly string[];
}

/** What one model cost across the thread, with its unpriced tokens kept visible. */
export interface TraceModelSpend {
  readonly model: string;
  readonly usage: TraceUsageParts;
  readonly tokens: number;
  /** Priced subtotal; null when none of this model's tokens has a known price. */
  readonly costUsd: number | null;
  readonly unpricedTokens: number;
  readonly requestCount: number;
}

type Projection = Pick<
  ThreadStructure,
  | "runs"
  | "attempts"
  | "providerTurns"
  | "subagents"
  | "visibleTurnItems"
  | "providerThreads"
  | "thread"
>;

export interface TraceRow {
  readonly id: string;
  readonly parentId: string | null;
  /** 0 for a turn, 1 for its steps, and deeper for work a step owns. */
  readonly depth: number;
  readonly kind: TraceRowKind;
  readonly category: TraceCategory;
  /** The turn row every step of this row belongs to; the turn's own id on a turn row. */
  readonly turnId: string;
  /** The visible item this row came from, for reading its live text. */
  readonly textItemId: string | null;
  readonly label: string;
  readonly typeLabel: string;
  /** What repeats of this step share, such as a command's program, for summing where time went. */
  readonly group: string;
  readonly status: string;
  readonly live: boolean;
  readonly startedAtMs: number | null;
  readonly endedAtMs: number | null;
  readonly durationMs: number | null;
  /** Duration without quiet stretches; only turns have any. */
  readonly activeMs: number | null;
  /** Sub-agent rows only: the sub-agent this row stands for. */
  readonly subagentId: string | null;
  readonly tokens: number | null;
  readonly costUsd: number | null;
  /** Turn rows only: tokens and their price by billing kind. */
  readonly usage: TraceUsageParts | null;
  readonly costParts: TraceUsageParts | null;
  /** Turn rows: this turn's model requests, oldest first, when the provider reports them. */
  readonly requests: readonly TraceRequest[] | null;
  /** Tokens left out of `costUsd` because their model has no known price. */
  readonly unpricedTokens: number;
  /** Turn rows only: where the turn's time went. */
  readonly timeParts: readonly TraceTimePart[] | null;
  readonly input: string | null;
  readonly output: string | null;
}

/** A span of a turn's own time window, in fractions of it. */
export interface TraceSpan {
  readonly start: number;
  readonly size: number;
}

/** A sub-agent with what it spent; a delegated one's cost and time come from its own thread. */
export interface TraceAgent {
  readonly id: string;
  /** The row standing for it in the trace, if any. */
  readonly rowId: string | null;
  readonly label: string;
  readonly task: string | null;
  readonly model: string | null;
  readonly status: string;
  readonly live: boolean;
  readonly thread: { readonly environmentId: string | null; readonly threadId: string } | null;
  readonly activeMs: number | null;
  readonly tokens: number | null;
  readonly costUsd: number | null;
  /** Delegated to its own thread: its cost is not part of this thread's turns. */
  readonly delegated: boolean;
  /** Its own work, grouped, biggest first. */
  readonly sinks: readonly TraceSink[];
  readonly stepCount: number;
}

export interface ThreadTrace {
  readonly rows: readonly TraceRow[];
  readonly turnCount: number;
  /** Time across turns: idle time between turns is left out. */
  readonly durationMs: number;
  /** `durationMs` without stretches where a turn sat open with nothing recorded. */
  readonly activeMs: number;
  readonly stepCount: number;
  readonly failedCount: number;
  readonly agents: readonly TraceAgent[];
  readonly tokens: number | null;
  readonly costUsd: number | null;
  /** The cost a provider reported for the whole conversation, which no step can be blamed for. */
  readonly reportedCost: { readonly amount: number; readonly currency: string } | null;
  readonly usage: TraceUsageParts | null;
  readonly costParts: TraceUsageParts | null;
  /** Spend per model, biggest first, so mixed conversations can be read apart. */
  readonly models: readonly TraceModelSpend[];
  /** Tokens left out of `costUsd` because their model has no known price. */
  readonly unpricedTokens: number;
  readonly requestCount: number;
  readonly timeParts: readonly TraceTimePart[];
  readonly live: boolean;
}

const EMPTY_TRACE: ThreadTrace = {
  rows: [],
  turnCount: 0,
  durationMs: 0,
  activeMs: 0,
  stepCount: 0,
  failedCount: 0,
  agents: [],
  tokens: null,
  costUsd: null,
  reportedCost: null,
  usage: null,
  costParts: null,
  models: [],
  unpricedTokens: 0,
  requestCount: 0,
  timeParts: [],
  live: false,
};

const ITEM_TYPE_LABELS = {
  assistant_message: msg({ context: "a model response in a trace" })`Response`,
  reasoning: msg({ context: "a model reasoning step in a trace" })`Reasoning`,
  proposed_plan: msg({ context: "a proposed plan step in a trace" })`Plan`,
  todo_list: msg({ context: "a task list step in a trace" })`Tasks`,
  command_execution: msg({ context: "a shell command step in a trace" })`Command`,
  file_change: msg({ context: "a file edit step in a trace" })`File change`,
  file_search: msg({ context: "a file search step in a trace" })`File search`,
  web_search: msg({ context: "a web search step in a trace" })`Web search`,
  dynamic_tool: msg({ context: "a tool call step in a trace" })`Tool`,
  subagent: msg({ context: "a subagent step in a trace" })`Sub-agent`,
  approval_request: msg({ context: "a permission request step in a trace" })`Approval`,
  user_input_request: msg({ context: "a question to the user in a trace" })`User input`,
  compaction: msg({ context: "a context compaction step in a trace" })`Compaction`,
} as const;

type ItemLabelType = keyof typeof ITEM_TYPE_LABELS;

const ITEM_CATEGORIES: Readonly<Record<string, TraceCategory>> = {
  assistant_message: "response",
  reasoning: "reasoning",
  command_execution: "command",
  file_change: "edit",
  file_search: "search",
  web_search: "search",
  dynamic_tool: "tool",
  subagent: "subagent",
  approval_request: "waiting",
  user_input_request: "waiting",
};

function itemCategory(type: string): TraceCategory {
  return ITEM_CATEGORIES[type] ?? "other";
}

export function isFailedStatus(status: string): boolean {
  return status === "failed" || status === "interrupted" || status === "cancelled";
}

const STEP_TYPES = new Set<string>(Object.keys(ITEM_TYPE_LABELS));

/** Steps that are calls out of the model, as opposed to its own reasoning and replies. */
const TOOL_CATEGORIES = new Set<TraceCategory>(["command", "edit", "search", "tool", "subagent"]);

function traceItemTypeLabel(type: string, resolve: MessageResolver = mSource): string {
  return type in ITEM_TYPE_LABELS
    ? resolve(ITEM_TYPE_LABELS[type as ItemLabelType])
    : resolve(msg({ context: "one step in a trace" })`Step`);
}

function epoch(value: DateTime.Utc | null | undefined): number | null {
  return value == null ? null : DateTime.toEpochMillis(value);
}

function isLiveStatus(status: string): boolean {
  return status === "pending" || status === "running" || status === "waiting";
}

function isLiveRunStatus(status: string): boolean {
  return status === "starting" || status === "running" || status === "waiting";
}

function firstLine(text: string | null | undefined, max = 160): string | null {
  if (text == null) return null;
  const line = text.trim().split("\n")[0]?.trim();
  if (line === undefined || line.length === 0) return null;
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function clip(text: string | null | undefined): string | null {
  if (text == null) return null;
  return text.length > 4000 ? `${text.slice(0, 3999)}…` : text;
}

function jsonText(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === "string") return clip(value);
  try {
    return clip(JSON.stringify(value, null, 2));
  } catch {
    return null;
  }
}

const ZERO_PARTS: TraceUsageParts = { cacheRead: 0, freshInput: 0, cacheWrite: 0, output: 0 };

function addParts(left: TraceUsageParts, right: TraceUsageParts): TraceUsageParts {
  return {
    cacheRead: left.cacheRead + right.cacheRead,
    freshInput: left.freshInput + right.freshInput,
    cacheWrite: left.cacheWrite + right.cacheWrite,
    output: left.output + right.output,
  };
}

function sumParts(parts: TraceUsageParts): number {
  return parts.cacheRead + parts.freshInput + parts.cacheWrite + parts.output;
}

function subtractParts(left: TraceUsageParts, right: TraceUsageParts): TraceUsageParts {
  return {
    cacheRead: Math.max(0, left.cacheRead - right.cacheRead),
    freshInput: Math.max(0, left.freshInput - right.freshInput),
    cacheWrite: Math.max(0, left.cacheWrite - right.cacheWrite),
    output: Math.max(0, left.output - right.output),
  };
}

/** Input counts include cache reads and writes. */
function usageParts(usage: TurnTokenUsage | undefined): TraceUsageParts | null {
  if (usage === undefined || usage.usageStatus === "unavailable") return null;
  if (usage.inputTokens === undefined && usage.outputTokens === undefined) return null;
  const cacheRead = usage.cachedInputTokens ?? 0;
  const cacheWrite = usage.cacheCreationTokens ?? 0;
  return {
    cacheRead,
    cacheWrite,
    freshInput: Math.max(0, (usage.inputTokens ?? 0) - cacheRead - cacheWrite),
    output: usage.outputTokens ?? 0,
  };
}

/** Omitted cache rates use the input rate. */
function priceParts(parts: TraceUsageParts, price: UsageModelPriceOverride): TraceUsageParts {
  const perToken = (rate: number) => rate / 1_000_000;
  return {
    cacheRead:
      parts.cacheRead *
      perToken(price.cacheReadCostPerMillionTokens ?? price.inputCostPerMillionTokens),
    freshInput: parts.freshInput * perToken(price.inputCostPerMillionTokens),
    cacheWrite:
      parts.cacheWrite *
      perToken(price.cacheWriteCostPerMillionTokens ?? price.inputCostPerMillionTokens),
    output: parts.output * perToken(price.outputCostPerMillionTokens),
  };
}

/** Input counts include cache reads and writes; a request reports its uncached input directly. */
function requestParts(request: TurnRequestTokenUsage): TraceUsageParts {
  return {
    cacheRead: request.cachedInputTokens ?? 0,
    cacheWrite: request.cacheCreationTokens ?? 0,
    freshInput: request.inputTokens,
    output: request.outputTokens,
  };
}

interface ModelSpend {
  usage: TraceUsageParts;
  pricedCost: TraceUsageParts | null;
  pricedTokens: number;
  unpricedTokens: number;
  requestCount: number;
}

function emptyModelSpend(): ModelSpend {
  return {
    usage: ZERO_PARTS,
    pricedCost: null,
    pricedTokens: 0,
    unpricedTokens: 0,
    requestCount: 0,
  };
}

function addModelSpend(
  byModel: Map<string, ModelSpend>,
  model: string,
  parts: TraceUsageParts,
  price: UsageModelPriceOverride | undefined,
  requestCount = 0,
): void {
  if (sumParts(parts) === 0 && requestCount === 0) return;
  const entry = byModel.get(model) ?? emptyModelSpend();
  entry.usage = addParts(entry.usage, parts);
  entry.requestCount += requestCount;
  if (price === undefined) entry.unpricedTokens += sumParts(parts);
  else {
    entry.pricedCost = addParts(entry.pricedCost ?? ZERO_PARTS, priceParts(parts, price));
    entry.pricedTokens += sumParts(parts);
  }
  byModel.set(model, entry);
}

function mergeModelSpend(
  byModel: Map<string, ModelSpend>,
  model: string,
  source: ModelSpend,
): void {
  const entry = byModel.get(model) ?? emptyModelSpend();
  entry.usage = addParts(entry.usage, source.usage);
  entry.pricedCost =
    source.pricedCost === null
      ? entry.pricedCost
      : addParts(entry.pricedCost ?? ZERO_PARTS, source.pricedCost);
  entry.pricedTokens += source.pricedTokens;
  entry.unpricedTokens += source.unpricedTokens;
  entry.requestCount += source.requestCount;
  byModel.set(model, entry);
}

interface RunUsage {
  readonly usage: TraceUsageParts | null;
  readonly cost: TraceUsageParts | null;
  readonly unpricedTokens: number;
  readonly requests: readonly TraceRequest[];
  readonly byModel: ReadonlyMap<string, ModelSpend>;
}

/**
 * Sums the provider's per-turn usage through the run's attempts; `usedTokens` is context
 * pressure, not a turn's cost. Per-request usage, when present, splits the total by model.
 */
function runUsage(
  run: OrchestrationV2Run,
  attempts: readonly OrchestrationV2RunAttempt[],
  providerTurns: readonly OrchestrationV2ProviderTurn[],
  prices: TracePrices | null,
): RunUsage {
  const attemptIds = new Set(
    attempts.filter((attempt) => attempt.runId === run.id).map((attempt) => attempt.id),
  );
  let usage: TraceUsageParts | null = null;
  const requests: TraceRequest[] = [];
  const byModel = new Map<string, ModelSpend>();
  const seenRequests = new Set<string>();
  for (const turn of providerTurns) {
    if (turn.runAttemptId === null || !attemptIds.has(turn.runAttemptId)) continue;
    const fallbackModel = turn.turnTokenUsage?.models?.[0] ?? run.modelSelection.model;
    const aggregate = usageParts(turn.turnTokenUsage);
    let attributed: TraceUsageParts | null = null;
    for (const request of turn.turnTokenUsage?.requests ?? []) {
      if (seenRequests.has(request.id)) continue;
      seenRequests.add(request.id);
      const model = request.model ?? fallbackModel;
      const parts = requestParts(request);
      const price = prices?.[model];
      const costParts = price === undefined ? null : priceParts(parts, price);
      requests.push({
        id: request.id,
        model,
        atMs: request.atMs ?? null,
        usage: parts,
        tokens: sumParts(parts),
        costUsd: costParts === null ? null : sumParts(costParts),
        costParts,
        tools: request.tools ?? [],
      });
      addModelSpend(byModel, model, parts, price, 1);
      attributed = addParts(attributed ?? ZERO_PARTS, parts);
    }
    const turnParts = aggregate ?? attributed;
    if (turnParts === null) continue;
    usage = addParts(usage ?? ZERO_PARTS, turnParts);
    if (attributed === null) {
      addModelSpend(byModel, fallbackModel, turnParts, prices?.[fallbackModel]);
    } else if (aggregate !== null) {
      addModelSpend(
        byModel,
        fallbackModel,
        subtractParts(aggregate, attributed),
        prices?.[fallbackModel],
      );
    }
  }
  let cost: TraceUsageParts | null = null;
  let unpricedTokens = 0;
  for (const entry of byModel.values()) {
    if (entry.pricedCost !== null) cost = addParts(cost ?? ZERO_PARTS, entry.pricedCost);
    unpricedTokens += entry.unpricedTokens;
  }
  return {
    usage,
    cost,
    unpricedTokens: prices === null ? 0 : unpricedTokens,
    requests,
    byModel,
  };
}

/** The models runUsage prices, sorted so equal sets share one price query. */
export function traceModels(projections: readonly Projection[]): string[] {
  const models = new Set<string>();
  for (const projection of projections) {
    for (const run of projection.runs) models.add(run.modelSelection.model);
    for (const turn of projection.providerTurns) {
      const model = turn.turnTokenUsage?.models?.[0];
      if (model) models.add(model);
      for (const request of turn.turnTokenUsage?.requests ?? []) {
        if (request.model) models.add(request.model);
      }
    }
  }
  return [...models].filter((model) => model.trim() !== "").sort();
}

/** Longer than this with no step running is the turn sitting open, not the model generating. */
export const IDLE_GAP_MS = 5 * 60_000;

/** Stretches of [from, to] no interval covers. */
function uncoveredGaps(
  intervals: ReadonlyArray<readonly [number, number]>,
  from: number,
  to: number,
): Array<readonly [number, number]> {
  const gaps: Array<readonly [number, number]> = [];
  let cursor = from;
  for (const [start, end] of [...intervals].sort((left, right) => left[0] - right[0])) {
    if (start > cursor) gaps.push([cursor, Math.min(start, to)]);
    cursor = Math.max(cursor, end);
    if (cursor >= to) break;
  }
  if (to > cursor) gaps.push([cursor, to]);
  return gaps.filter(([start, end]) => end > start);
}

/** Busy time per step category; uncovered time is the model generating, or idle when a gap runs long. */
function turnTimeParts(
  steps: readonly RowDraft[],
  turnStart: number | null,
  turnEnd: number | null,
): TraceTimePart[] {
  const byCategory = new Map<TraceCategory, { ms: number; count: number }>();
  const intervals: Array<readonly [number, number]> = [];
  for (const step of steps) {
    const entry = byCategory.get(step.category) ?? { ms: 0, count: 0 };
    entry.count += 1;
    if (step.startedAtMs !== null && step.endedAtMs !== null && step.endedAtMs > step.startedAtMs) {
      entry.ms += step.endedAtMs - step.startedAtMs;
      intervals.push([step.startedAtMs, step.endedAtMs]);
    }
    byCategory.set(step.category, entry);
  }
  let model = 0;
  let idle = 0;
  if (turnStart !== null && turnEnd !== null) {
    for (const [start, end] of uncoveredGaps(intervals, turnStart, turnEnd)) {
      const gap = end - start;
      if (gap > IDLE_GAP_MS) idle += gap;
      else model += gap;
    }
  }
  const parts: TraceTimePart[] = [
    { category: "model", ms: model, count: 0 },
    { category: "idle", ms: idle, count: 0 },
  ];
  for (const [category, entry] of byCategory) parts.push({ category, ...entry });
  return parts;
}

function mergeTimeParts(all: ReadonlyArray<readonly TraceTimePart[]>): TraceTimePart[] {
  const merged = new Map<TraceCategory, { ms: number; count: number }>();
  for (const parts of all) {
    for (const part of parts) {
      const entry = merged.get(part.category) ?? { ms: 0, count: 0 };
      entry.ms += part.ms;
      entry.count += part.count;
      merged.set(part.category, entry);
    }
  }
  return [...merged]
    .map(([category, entry]) => ({ category, ...entry }))
    .filter((part) => part.ms > 0 || part.count > 0)
    .sort((left, right) => right.ms - left.ms);
}

/** A one-line label: workspace paths made relative, other long absolute paths cut to their tail. */
function compactLabel(text: string | null, workspaceRoot: string | undefined): string | null {
  if (text === null) return null;
  let label = text;
  const root = workspaceRoot?.replace(/\/+$/, "");
  if (root) {
    label = label
      .replace(new RegExp(`^cd ['"]?${escapeRegExp(root)}/?['"]? *&& *`), "")
      .replaceAll(`${root}/`, "")
      .replaceAll(root, ".");
  }
  return label.replace(/(?<![\w.~-])\/[^\s'"`:;,)]+/g, (path) => {
    const segments = path.split("/").filter(Boolean);
    return segments.length > 3 ? `…/${segments.slice(-2).join("/")}` : path;
  });
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A command's program and subcommands, without flags, paths, ids, quoted arguments, a leading `cd`, or variable setup. */
export function commandHead(command: string): string {
  for (const segment of command.split(/\s*(?:&&|\|\||[|;])\s*/)) {
    if (/^cd(\s|$)/.test(segment)) continue;
    const head = segmentHead(segment);
    if (head) return head;
  }
  return command;
}

const ID_LIKE = /^(?:\d+|[0-9a-f]{7,}|[A-Za-z]{0,3}\d+(?:-\d+)+)$/i;

function segmentHead(segment: string): string {
  const words: string[] = [];
  let previous = "";
  for (const word of segment.trim().split(/\s+/)) {
    if (!word) continue;
    const flag = word.startsWith("-");
    const value = /[/…'"`$*.=:<>&]/.test(word);
    const flagValue =
      previous.startsWith("-") &&
      !previous.includes("=") &&
      (/[/…$]/.test(word) || /^\d+$/.test(word) || previous === "-C");
    const skip = flag || /^[A-Za-z_][A-Za-z0-9_]*=/.test(word) || flagValue;
    previous = word;
    if (skip) continue;
    // Hashes and ids (96c20f8, F1-05) are arguments, so they end the head too.
    if (words.length > 0 && (value || ID_LIKE.test(word))) break;
    words.push(word);
    if (words.length === 4) break;
  }
  return words.join(" ");
}

interface ItemContent {
  readonly group?: string | null;
  readonly label: string | null;
  readonly input: string | null;
  readonly output: string | null;
}

function itemContent(
  item: ThreadStructure["visibleTurnItems"][number]["item"],
  subagent: OrchestrationV2Subagent | undefined,
  workspaceRoot: string | undefined,
): ItemContent {
  const displayPath = (path: string) => formatWorkspaceRelativePath(path, workspaceRoot);
  const title = firstLine(item.title);
  switch (item.type) {
    case "command_execution":
      return {
        label: compactLabel(firstLine(item.input) ?? title, workspaceRoot),
        input: clip(item.input),
        output: clip(item.output),
      };
    case "file_change": {
      const paths =
        item.changes?.map((change) => displayPath(change.path)).join("\n") ??
        displayPath(item.fileName);
      const counts =
        item.additions !== undefined || item.deletions !== undefined
          ? `+${item.additions ?? 0} −${item.deletions ?? 0}`
          : null;
      return {
        label: compactLabel(firstLine(displayPath(item.fileName)) ?? title, workspaceRoot),
        input: paths,
        output: counts,
      };
    }
    case "file_search":
      return {
        label: compactLabel(item.pattern ?? title, workspaceRoot),
        input: item.pattern ?? null,
        output: item.results?.map((result) => result.fileName).join("\n") ?? null,
      };
    case "web_search": {
      const patterns = item.patterns?.join("\n") ?? null;
      return {
        label: item.patterns?.[0] ?? title,
        input: patterns,
        output: item.results?.map((result) => result.title).join("\n") ?? null,
      };
    }
    case "dynamic_tool":
      return {
        group: item.toolName ?? title?.split(/\s+/)[0] ?? null,
        label: compactLabel(title ?? item.toolName ?? null, workspaceRoot),
        input: jsonText(item.input),
        output: jsonText(item.output),
      };
    case "subagent":
      return {
        label: firstLine(subagent?.title) ?? firstLine(item.prompt) ?? title,
        input: clip(item.prompt),
        output: clip(item.result),
      };
    case "approval_request":
      return { label: firstLine(item.prompt) ?? title, input: clip(item.prompt), output: null };
    case "user_input_request":
      return {
        label: title,
        input: item.questions.map((question) => question.question).join("\n") || null,
        output: null,
      };
    case "compaction":
      return { label: title, input: null, output: clip(item.summary) };
    case "proposed_plan":
      return { label: title, input: null, output: clip(item.markdown) };
    case "todo_list":
      return {
        label: title,
        input: null,
        output: item.steps.map((step) => step.text).join("\n"),
      };
    default:
      return { label: title, input: null, output: null };
  }
}

interface RowDraft extends Omit<TraceRow, "parentId" | "depth" | "durationMs" | "activeMs"> {
  readonly ordinal: number;
  readonly children: RowDraft[];
}

function toRow(draft: RowDraft, parentId: string | null, depth: number): TraceRow {
  const { ordinal: _ordinal, children: _children, ...row } = draft;
  const durationMs =
    draft.startedAtMs !== null && draft.endedAtMs !== null
      ? Math.max(0, draft.endedAtMs - draft.startedAtMs)
      : null;
  const quiet = draft.timeParts?.find((part) => part.category === "idle")?.ms ?? 0;
  const activeMs = durationMs === null ? null : Math.max(0, durationMs - quiet);
  return { ...row, parentId, depth, durationMs, activeMs };
}

function flatten(drafts: readonly RowDraft[], parentId: string | null, depth: number): TraceRow[] {
  const rows: TraceRow[] = [];
  for (const draft of drafts) {
    rows.push(toRow(draft, parentId, depth));
    rows.push(...flatten(draft.children, draft.id, depth + 1));
  }
  return rows;
}

function reportedCost(projection: Projection) {
  const active = projection.providerThreads.find(
    (thread) => thread.id === projection.thread.activeProviderThreadId,
  );
  const withCost = projection.providerThreads.filter(
    (thread) => thread.contextUsage?.cost !== undefined,
  );
  const source =
    active?.contextUsage?.cost !== undefined
      ? active
      : withCost.reduce<(typeof withCost)[number] | null>(
          (latest, thread) =>
            latest === null ||
            DateTime.toEpochMillis(thread.updatedAt) > DateTime.toEpochMillis(latest.updatedAt)
              ? thread
              : latest,
          null,
        );
  const cost = source?.contextUsage?.cost;
  return cost === undefined ? null : { amount: cost.amount, currency: cost.currency };
}

/** Whether any row would grow right now, so a caller knows whether it needs a ticking clock. */
export function traceProjectionIsLive(projection: Projection): boolean {
  return (
    projection.runs.some((run) => isLiveRunStatus(run.status)) ||
    projection.visibleTurnItems.some((visible) => isLiveStatus(visible.item.status)) ||
    projection.subagents.some((agent) => isLiveStatus(agent.status))
  );
}

export function deriveThreadTrace(
  projection: Projection,
  nowMs: number,
  resolve: MessageResolver = mSource,
  prices: TracePrices | null = null,
  workspaceRoot?: string,
  /** Delegated sub-agents' own traces, by their thread id. */
  children: ReadonlyMap<string, ThreadTrace> | null = null,
): ThreadTrace {
  if (projection.runs.length === 0) return EMPTY_TRACE;
  const childTrace = (agent: OrchestrationV2Subagent | undefined) => {
    const threadId = agent?.childThreadId ?? agent?.remoteChild?.threadId;
    return threadId == null ? undefined : children?.get(threadId);
  };
  const subagentsById = new Map(projection.subagents.map((agent) => [agent.id, agent]));
  const runs = [...projection.runs].sort((left, right) => left.ordinal - right.ordinal);
  const drafts: RowDraft[] = [];
  let durationMs = 0;
  let totalUsage: TraceUsageParts | null = null;
  let totalCost: TraceUsageParts | null = null;
  let totalUnpricedTokens = 0;
  let requestCount = 0;
  const totalByModel = new Map<string, ModelSpend>();
  const allTimeParts: TraceTimePart[][] = [];
  let live = false;

  for (const run of runs) {
    const items = projection.visibleTurnItems
      .filter((visible) => visible.item.runId === run.id)
      .map((visible) => visible.item);
    const runLive = isLiveRunStatus(run.status);
    const times = items.flatMap((item) => {
      const start = epoch(item.startedAt);
      const end = epoch(item.completedAt) ?? (isLiveStatus(item.status) ? nowMs : start);
      return [...(start === null ? [] : [start]), ...(end === null ? [] : [end])];
    });
    const runStart = epoch(orchestrationV2RunWorkStartedAt(run));
    const runEnd =
      epoch(run.completedAt) ?? (runLive || run.status === "queued" ? null : epoch(run.startedAt));
    const turnStart = [runStart, ...times].filter((time): time is number => time !== null);
    const startedAtMs = turnStart.length > 0 ? Math.min(...turnStart) : null;
    const ends = [...times, ...(runEnd === null ? [] : [runEnd]), ...(runLive ? [nowMs] : [])];
    const endedAtMs = ends.length > 0 ? Math.max(...ends) : startedAtMs;
    const { usage, cost, unpricedTokens, requests, byModel } = runUsage(
      run,
      projection.attempts,
      projection.providerTurns,
      prices,
    );
    if (usage !== null) totalUsage = addParts(totalUsage ?? ZERO_PARTS, usage);
    if (cost !== null) totalCost = addParts(totalCost ?? ZERO_PARTS, cost);
    totalUnpricedTokens += unpricedTokens;
    requestCount += requests.length;
    for (const [model, entry] of byModel) mergeModelSpend(totalByModel, model, entry);
    durationMs +=
      startedAtMs === null || endedAtMs === null ? 0 : Math.max(0, endedAtMs - startedAtMs);
    if (runLive) live = true;

    const userMessage = items.find((item) => item.type === "user_message");
    const assistantMessages = items.filter((item) => item.type === "assistant_message");
    const lastAssistant = assistantMessages[assistantMessages.length - 1];
    const turnLabel =
      firstLine(userMessage?.type === "user_message" ? userMessage.text : null) ??
      resolve(msg({ context: "one turn of a conversation" })`Turn ${{ ordinal: run.ordinal }}`);

    const stepItems = items.filter((item) => STEP_TYPES.has(item.type));
    const draftsById = new Map<string, RowDraft>();
    const ordered = [...stepItems].sort((left, right) => left.ordinal - right.ordinal);
    const childRows: RowDraft[] = [];
    for (const item of ordered) {
      const subagent = item.type === "subagent" ? subagentsById.get(item.subagentId) : undefined;
      const content = itemContent(item, subagent, workspaceRoot);
      const typeLabel = traceItemTypeLabel(item.type, resolve);
      const itemStart = epoch(item.startedAt);
      const itemEnd =
        epoch(item.completedAt) ??
        (isLiveStatus(item.status) ? nowMs : subagent ? epoch(subagent.completedAt) : null);
      const start = itemStart ?? epoch(subagent?.startedAt);
      const end = itemEnd ?? epoch(subagent?.completedAt);
      const liveRow = isLiveStatus(item.status) || isLiveStatus(subagent?.status ?? "");
      if (liveRow) live = true;
      const label = content.label ?? typeLabel;
      const child = childTrace(subagent);
      const draft: RowDraft = {
        id: `item:${item.id}`,
        kind: item.type === "subagent" ? "subagent" : "step",
        category: itemCategory(item.type),
        turnId: run.id,
        textItemId: item.type === "assistant_message" || item.type === "reasoning" ? item.id : null,
        label,
        typeLabel,
        group:
          item.type === "command_execution"
            ? commandHead(label)
            : (content.group ?? (item.type === "subagent" ? label : typeLabel)),
        status: subagent?.status ?? item.status,
        live: liveRow,
        startedAtMs: start,
        endedAtMs: end,
        subagentId: item.type === "subagent" ? item.subagentId : null,
        tokens: child?.tokens ?? subagent?.workflow?.totalTokens ?? null,
        costUsd: child?.costUsd ?? null,
        usage: null,
        costParts: null,
        requests: null,
        unpricedTokens: 0,
        timeParts: null,
        input: content.input,
        output: content.output,
        ordinal: item.ordinal,
        children: [],
      };
      draftsById.set(item.id, draft);
      const parent = item.parentItemId === null ? undefined : draftsById.get(item.parentItemId);
      if (parent === undefined) {
        childRows.push(draft);
      } else {
        parent.children.push(draft);
      }
    }

    const seenSubagents = new Set(
      stepItems.flatMap((item) => (item.type === "subagent" ? [item.subagentId] : [])),
    );
    for (const agent of projection.subagents) {
      if (agent.runId !== run.id || seenSubagents.has(agent.id)) continue;
      const child = childTrace(agent);
      childRows.push({
        id: `subagent:${agent.id}`,
        kind: "subagent",
        category: "subagent",
        turnId: run.id,
        textItemId: null,
        label:
          firstLine(agent.title) ??
          firstLine(agent.prompt) ??
          traceItemTypeLabel("subagent", resolve),
        typeLabel: traceItemTypeLabel("subagent", resolve),
        group: firstLine(agent.title) ?? traceItemTypeLabel("subagent", resolve),
        status: agent.status,
        live: isLiveStatus(agent.status),
        startedAtMs: epoch(agent.startedAt),
        endedAtMs: epoch(agent.completedAt) ?? (isLiveStatus(agent.status) ? nowMs : null),
        subagentId: agent.id,
        tokens: child?.tokens ?? agent.workflow?.totalTokens ?? null,
        costUsd: child?.costUsd ?? null,
        usage: null,
        costParts: null,
        requests: null,
        unpricedTokens: 0,
        timeParts: null,
        input: clip(agent.prompt),
        output: clip(agent.result),
        ordinal: Number.MAX_SAFE_INTEGER,
        children: [],
      });
      if (isLiveStatus(agent.status)) live = true;
    }
    childRows.sort((left, right) => left.ordinal - right.ordinal);
    const timeParts = turnTimeParts(childRows, startedAtMs, endedAtMs);
    allTimeParts.push(timeParts);

    const turnDraft: RowDraft = {
      id: `run:${run.id}`,
      kind: "turn",
      category: "model",
      turnId: run.id,
      textItemId: lastAssistant?.id ?? null,
      label: turnLabel,
      typeLabel: traceItemTypeLabel("assistant_message", resolve),
      group: turnLabel,
      status: run.status,
      live: runLive,
      startedAtMs,
      endedAtMs,
      subagentId: null,
      tokens: usage === null ? null : sumParts(usage),
      costUsd: cost === null ? null : sumParts(cost),
      usage,
      costParts: cost,
      requests: requests.length > 0 ? requests : null,
      unpricedTokens,
      timeParts: mergeTimeParts([timeParts]),
      input: clip(userMessage?.type === "user_message" ? userMessage.text : null),
      output: null,
      ordinal: run.ordinal,
      children: childRows,
    };
    drafts.push(turnDraft);
  }

  const rows = flatten(drafts, null, 0);
  const steps = rows.filter((row) => row.depth === 1);
  const turnRows = rows.filter((row) => row.kind === "turn");
  return {
    rows,
    turnCount: runs.length,
    durationMs,
    activeMs: turnRows.reduce((sum, turn) => sum + (turn.activeMs ?? 0), 0),
    stepCount: steps.filter((step) => TOOL_CATEGORIES.has(step.category)).length,
    failedCount: steps.filter((step) => isFailedStatus(step.status)).length,
    agents: traceAgents(projection.subagents, rows, children, nowMs, resolve),
    tokens: totalUsage === null ? null : sumParts(totalUsage),
    costUsd: totalCost === null ? null : sumParts(totalCost),
    reportedCost: reportedCost(projection),
    usage: totalUsage,
    costParts: totalCost,
    models: [...totalByModel]
      .map(([model, entry]) => ({
        model,
        usage: entry.usage,
        tokens: sumParts(entry.usage),
        costUsd: entry.pricedCost === null ? null : sumParts(entry.pricedCost),
        unpricedTokens: entry.unpricedTokens,
        requestCount: entry.requestCount,
      }))
      .sort((left, right) => right.tokens - left.tokens || left.model.localeCompare(right.model)),
    unpricedTokens: totalUnpricedTokens,
    requestCount,
    timeParts: mergeTimeParts(allTimeParts),
    live,
  };
}

// Tool names arrive as `mcp__t3-code__delegate_task`, `t3-code.delegate_task` or bare `Agent`.
const DISPATCH_TOOL = /(?:^|[^A-Za-z0-9])(?:delegate_task|Agent|Task)$/;

/** Repeats of one kind of work, summed, so a trace can say where time went. */
export interface TraceSink {
  readonly key: string;
  readonly label: string;
  readonly category: TraceCategory;
  readonly count: number;
  readonly failed: number;
  readonly totalMs: number;
  /** Its steps, slowest first. */
  readonly steps: readonly TraceRow[];
}

/** Groups top-level steps by what they ran, biggest total time first; nested work is inside its parent's time. */
export function traceSinks(rows: readonly TraceRow[], depth = 1): TraceSink[] {
  const sinks = new Map<string, { label: string; category: TraceCategory; steps: TraceRow[] }>();
  const hasSubagents = rows.some((row) => row.depth === depth && row.category === "subagent");
  for (const row of rows) {
    if (row.depth !== depth) continue;
    // The call that starts a sub-agent takes milliseconds; the sub-agent's own row carries its time.
    if (
      hasSubagents &&
      row.category === "tool" &&
      !isFailedStatus(row.status) &&
      DISPATCH_TOOL.test(row.group)
    )
      continue;
    const key = `${row.category}:${row.group}`;
    const sink = sinks.get(key);
    if (sink) sink.steps.push(row);
    else sinks.set(key, { label: row.group, category: row.category, steps: [row] });
  }
  return [...sinks]
    .map(([key, sink]) => ({
      key,
      label: sink.label,
      category: sink.category,
      count: sink.steps.length,
      failed: sink.steps.filter((step) => isFailedStatus(step.status)).length,
      totalMs: sink.steps.reduce((sum, step) => sum + (step.durationMs ?? 0), 0),
      steps: [...sink.steps].sort(
        (left, right) => (right.durationMs ?? 0) - (left.durationMs ?? 0),
      ),
    }))
    .sort((left, right) => right.totalMs - left.totalMs || right.count - left.count);
}

const SHARED_PREFIX_MIN = 24;

/** Drops the long prefix that steps in one sink share, so the part that differs stays visible. */
export function distinctLabels(labels: readonly string[]): readonly string[] {
  const first = labels[0];
  if (first === undefined || labels.length < 2) return labels;
  let shared = first.length;
  for (const label of labels) {
    let index = 0;
    while (index < shared && index < label.length && label[index] === first[index]) index++;
    shared = index;
  }
  const cut = first.lastIndexOf(" ", shared);
  if (cut < SHARED_PREFIX_MIN) return labels;
  return labels.map((label) => `…${label.slice(cut)}`);
}

function traceAgents(
  subagents: readonly OrchestrationV2Subagent[],
  rows: readonly TraceRow[],
  children: ReadonlyMap<string, ThreadTrace> | null,
  nowMs: number,
  resolve: MessageResolver,
): TraceAgent[] {
  const rowsBySubagent = new Map(
    rows.flatMap((row) => (row.subagentId === null ? [] : [[row.subagentId, row] as const])),
  );
  return subagents.map((agent) => {
    const row = rowsBySubagent.get(agent.id);
    const threadId = agent.childThreadId ?? agent.remoteChild?.threadId ?? null;
    const child = threadId === null ? undefined : children?.get(threadId);
    const nested = row === undefined ? [] : rows.filter((step) => step.parentId === row.id);
    const started = epoch(agent.startedAt);
    const ended = epoch(agent.completedAt) ?? (isLiveStatus(agent.status) ? nowMs : null);
    return {
      id: agent.id,
      rowId: row?.id ?? null,
      label:
        firstLine(agent.title, 80) ??
        firstLine(agent.remoteChild?.title, 80) ??
        resolve(ITEM_TYPE_LABELS.subagent),
      task: firstLine(agent.prompt, 240),
      model: agent.executedModel ?? agent.model ?? null,
      status: agent.status,
      live: isLiveStatus(agent.status),
      thread:
        threadId === null
          ? null
          : { environmentId: agent.remoteChild?.environmentId ?? null, threadId },
      delegated: agent.origin === "app_owned",
      activeMs:
        child?.activeMs ??
        agent.workflow?.durationMs ??
        (started !== null && ended !== null ? Math.max(0, ended - started) : null),
      tokens: child?.tokens ?? agent.workflow?.totalTokens ?? null,
      costUsd: child?.costUsd ?? null,
      sinks: child ? traceSinks(child.rows) : traceSinks(nested, (row?.depth ?? 0) + 1),
      stepCount:
        child?.stepCount ?? nested.filter((step) => TOOL_CATEGORIES.has(step.category)).length,
    };
  });
}

/** A turn's clock with long quiet stretches cut out, so its work fills the width. */
export interface FoldedAxis {
  readonly totalMs: number;
  /** Where quiet stretches were cut, as 0-1 positions on the folded axis, with the time cut. */
  readonly breaks: readonly { readonly at: number; readonly ms: number }[];
  readonly place: (epochMs: number) => number;
}

export function foldedAxis(turn: TraceRow, steps: readonly TraceRow[]): FoldedAxis | null {
  const from = turn.startedAtMs;
  const to = turn.endedAtMs;
  if (from === null || to === null || to <= from) return null;
  const intervals = steps.flatMap((step) =>
    step.startedAtMs !== null && step.endedAtMs !== null
      ? [[step.startedAtMs, step.endedAtMs] as const]
      : [],
  );
  const cuts = uncoveredGaps(intervals, from, to).filter(
    ([start, end]) => end - start > IDLE_GAP_MS,
  );
  const cutMs = cuts.reduce((sum, [start, end]) => sum + (end - start), 0);
  const totalMs = Math.max(1, to - from - cutMs);
  const foldedMs = (epochMs: number) => {
    const at = Math.min(Math.max(epochMs, from), to);
    let removed = 0;
    for (const [start, end] of cuts) {
      if (at >= end) removed += end - start;
      else if (at > start) removed += at - start;
    }
    return at - from - removed;
  };
  return {
    totalMs,
    breaks: cuts.map(([start, end]) => ({ at: foldedMs(start) / totalMs, ms: end - start })),
    place: (epochMs) => foldedMs(epochMs) / totalMs,
  };
}

/** One kind of work in a turn on a single line, each run a mark on it. */
export interface TraceLane {
  readonly sink: TraceSink;
  readonly marks: readonly (TraceSpan & { readonly failed: boolean; readonly rowId: string })[];
}

/** Below this share of a turn's or thread's summed time, work is folded into one "more" line. */
const MINOR_SHARE = 0.03;

/** A turn's direct steps as lanes in order of first start; minor kinds are summed into `rest` unless `everything`. */
export function turnLanes(
  steps: readonly TraceRow[],
  axis: FoldedAxis,
  everything = false,
): { readonly lanes: readonly TraceLane[]; readonly minor: readonly TraceSink[] } {
  const sinks = steps.length === 0 ? [] : traceSinks(steps, steps[0]?.depth ?? 1);
  const major = majorSinks(sinks);
  const kept = everything ? sinks : major;
  const firstStart = (sink: TraceSink) =>
    Math.min(...sink.steps.map((step) => step.startedAtMs ?? Number.POSITIVE_INFINITY));
  const lanes = kept
    .toSorted((left, right) => firstStart(left) - firstStart(right))
    .map((sink) => ({
      sink,
      marks: sink.steps.flatMap((step) => {
        if (step.startedAtMs === null) return [];
        const start = axis.place(step.startedAtMs);
        const end = axis.place(step.endedAtMs ?? step.startedAtMs);
        return [
          {
            start,
            size: Math.max(0, end - start),
            failed: isFailedStatus(step.status),
            rowId: step.id,
          },
        ];
      }),
    }));
  return { lanes, minor: sinks.filter((sink) => !major.includes(sink)) };
}

/** Sinks worth a row of their own: failures, and anything at least `MINOR_SHARE` of the total. */
export function majorSinks<Sink extends Pick<TraceSink, "totalMs" | "failed">>(
  sinks: readonly Sink[],
): Sink[] {
  const total = sinks.reduce((sum, sink) => sum + sink.totalMs, 0);
  if (!(total > 0)) return sinks.filter((sink, index) => index === 0 || sink.failed > 0);
  const major = sinks.filter((sink) => sink.failed > 0 || sink.totalMs >= total * MINOR_SHARE);
  return major.length > 0 ? major : sinks.slice(0, 1);
}

export type LedgerGrouping = "tool" | "turn" | "model" | "request";

/** One request as a ledger group sees it: `weight` is the group's part of it. */
export interface LedgerEntry {
  readonly request: TraceRequest;
  /** 1-based position of the request's turn in the trace. */
  readonly turnIndex: number;
  readonly turnLabel: string;
  readonly weight: number;
}

export interface LedgerGroup {
  readonly key: string;
  /** Null for requests that called no tool: the model only answered. */
  readonly label: string | null;
  /** Usage a turn reported beyond its listed requests, which no request can be blamed for. */
  readonly unattributed: boolean;
  /** Distinct model requests in the group; 0 when the provider reports only turn totals. */
  readonly requestCount: number;
  /** Mean prompt size (cache read, input, and cache write) of the group's requests. */
  readonly avgContext: number | null;
  readonly usage: TraceUsageParts;
  readonly tokens: number;
  readonly costParts: TraceUsageParts | null;
  readonly costUsd: number | null;
  /** Costliest first. */
  readonly entries: readonly LedgerEntry[];
}

function scaleParts(parts: TraceUsageParts, factor: number): TraceUsageParts {
  return {
    cacheRead: parts.cacheRead * factor,
    freshInput: parts.freshInput * factor,
    cacheWrite: parts.cacheWrite * factor,
    output: parts.output * factor,
  };
}

export function requestContext(request: TraceRequest): number {
  return request.usage.cacheRead + request.usage.freshInput + request.usage.cacheWrite;
}

/** What a ledger ranks by: cost, falling back to tokens when nothing is priced. */
export function ledgerValue(
  item: { readonly costUsd: number | null; readonly tokens: number },
  measure: "tokens" | "cost",
): number {
  return measure === "cost" ? (item.costUsd ?? 0) : item.tokens;
}

/**
 * Groups the thread's model requests so the costliest kind of work leads. A request that
 * called several tools is split across them by call count, so shares add up to the total.
 */
export function costLedger(
  rows: readonly TraceRow[],
  grouping: LedgerGrouping,
  measure: "tokens" | "cost",
): LedgerGroup[] {
  interface Draft {
    label: string | null;
    unattributed: boolean;
    requestIds: Set<string>;
    contextSum: number;
    usage: TraceUsageParts;
    costParts: TraceUsageParts | null;
    entries: LedgerEntry[];
  }
  const drafts = new Map<string, Draft>();
  const draftFor = (key: string, label: string | null, unattributed = false) => {
    let draft = drafts.get(key);
    if (draft === undefined) {
      draft = {
        label,
        unattributed,
        requestIds: new Set(),
        contextSum: 0,
        usage: ZERO_PARTS,
        costParts: null,
        entries: [],
      };
      drafts.set(key, draft);
    }
    return draft;
  };
  const turns = rows.filter((row) => row.kind === "turn");
  turns.forEach((turn, index) => {
    const turnIndex = index + 1;
    const requests = turn.requests ?? [];
    if (turn.usage !== null) {
      let usage = turn.usage;
      let costParts = turn.costParts;
      for (const request of requests) {
        usage = subtractParts(usage, request.usage);
        if (costParts !== null && request.costParts !== null) {
          costParts = subtractParts(costParts, request.costParts);
        }
      }
      if (sumParts(usage) > 0) {
        const draft =
          grouping === "turn"
            ? draftFor(turn.id, turn.label)
            : draftFor("unattributed", null, true);
        draft.usage = addParts(draft.usage, usage);
        if (costParts !== null)
          draft.costParts = addParts(draft.costParts ?? ZERO_PARTS, costParts);
      }
    }
    for (const request of requests) {
      const shares: Array<readonly [string, string | null, number]> = [];
      if (grouping === "tool") {
        const counts = new Map<string, number>();
        for (const tool of request.tools) counts.set(tool, (counts.get(tool) ?? 0) + 1);
        if (counts.size === 0) shares.push(["", null, 1]);
        for (const [tool, count] of counts) {
          shares.push([`tool:${tool}`, tool, count / request.tools.length]);
        }
      } else if (grouping === "turn") {
        shares.push([turn.id, turn.label, 1]);
      } else if (grouping === "model") {
        shares.push([`model:${request.model}`, request.model, 1]);
      } else {
        shares.push([request.id, request.tools.length > 0 ? request.tools.join(", ") : null, 1]);
      }
      for (const [key, label, weight] of shares) {
        const draft = draftFor(key, label);
        draft.requestIds.add(request.id);
        draft.contextSum += requestContext(request);
        draft.usage = addParts(draft.usage, scaleParts(request.usage, weight));
        if (request.costParts !== null) {
          draft.costParts = addParts(
            draft.costParts ?? ZERO_PARTS,
            scaleParts(request.costParts, weight),
          );
        }
        draft.entries.push({ request, turnIndex, turnLabel: turn.label, weight });
      }
    }
  });
  const entryValue = (entry: LedgerEntry) =>
    measure === "cost"
      ? (entry.request.costUsd ?? 0) * entry.weight
      : entry.request.tokens * entry.weight;
  return [...drafts]
    .map(([key, draft]) => ({
      key,
      label: draft.label,
      unattributed: draft.unattributed,
      requestCount: draft.requestIds.size,
      avgContext: draft.requestIds.size > 0 ? draft.contextSum / draft.requestIds.size : null,
      usage: draft.usage,
      tokens: sumParts(draft.usage),
      costParts: draft.costParts,
      costUsd: draft.costParts === null ? null : sumParts(draft.costParts),
      entries: draft.entries.sort((left, right) => entryValue(right) - entryValue(left)),
    }))
    .sort(
      (left, right) =>
        ledgerValue(right, measure) - ledgerValue(left, measure) || right.tokens - left.tokens,
    );
}
