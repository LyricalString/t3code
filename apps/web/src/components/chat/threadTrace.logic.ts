import {
  orchestrationV2RunWorkStartedAt,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2Subagent,
  type TurnTokenUsage,
  type UsageModelPriceOverride,
} from "@t3tools/contracts";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import * as DateTime from "effect/DateTime";
import { msg } from "gt-react";

import { formatWorkspaceRelativePath } from "../../filePathDisplay";
import { m, type MessageResolver } from "../../i18n/messages";

/** The environment's per-model prices, in USD per million tokens, keyed by native model id. */
export type TracePrices = Readonly<Record<string, UsageModelPriceOverride>>;

export type TraceMeasure = "time" | "tokens" | "cost";

export type TraceRowKind = "turn" | "step" | "subagent";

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
  /** The turn row every step of this row belongs to; the turn's own id on a turn row. */
  readonly turnId: string;
  /** The visible item this row came from, for reading its live text. */
  readonly textItemId: string | null;
  readonly label: string;
  readonly typeLabel: string;
  readonly status: string;
  readonly live: boolean;
  readonly startedAtMs: number | null;
  readonly endedAtMs: number | null;
  readonly durationMs: number | null;
  readonly tokens: number | null;
  readonly costUsd: number | null;
  readonly input: string | null;
  readonly output: string | null;
}

/** A bar on the measure axis, in fractions of the whole. */
export interface TraceBar {
  readonly start: number;
  readonly size: number;
}

export interface TraceMarks {
  readonly slowestRowId: string | null;
  readonly costliestRowId: string | null;
}

export interface ThreadTrace {
  readonly rows: readonly TraceRow[];
  readonly turnCount: number;
  /** Active time across turns: idle time between turns is left out. */
  readonly durationMs: number;
  readonly tokens: number | null;
  readonly costUsd: number | null;
  /** The cost a provider reported for the whole conversation, which no step can be blamed for. */
  readonly reportedCost: { readonly amount: number; readonly currency: string } | null;
  readonly marks: TraceMarks;
  readonly live: boolean;
}

const EMPTY_TRACE: ThreadTrace = {
  rows: [],
  turnCount: 0,
  durationMs: 0,
  tokens: null,
  costUsd: null,
  reportedCost: null,
  marks: { slowestRowId: null, costliestRowId: null },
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

const STEP_TYPES = new Set<string>(Object.keys(ITEM_TYPE_LABELS));

function traceItemTypeLabel(type: string, resolve: MessageResolver = m): string {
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

/** Sums the provider's per-turn usage; `usedTokens` is context pressure, not a turn's cost. */
function runTokens(
  run: OrchestrationV2Run,
  attempts: readonly OrchestrationV2RunAttempt[],
  providerTurns: readonly OrchestrationV2ProviderTurn[],
): number | null {
  const attemptIds = new Set(
    attempts.filter((attempt) => attempt.runId === run.id).map((attempt) => attempt.id),
  );
  if (attemptIds.size === 0) return null;
  let total = 0;
  let known = false;
  for (const turn of providerTurns) {
    if (turn.runAttemptId === null || !attemptIds.has(turn.runAttemptId)) continue;
    const usage = turnTokenUsageTotal(turn.turnTokenUsage);
    if (usage === null) continue;
    known = true;
    total += usage;
  }
  return known ? total : null;
}

/** Prices a run from the user's own per-model prices; null when any usage has no price. */
function runCostUsd(
  run: OrchestrationV2Run,
  attempts: readonly OrchestrationV2RunAttempt[],
  providerTurns: readonly OrchestrationV2ProviderTurn[],
  prices: TracePrices | null,
): number | null {
  if (prices === null) return null;
  const attemptIds = new Set(
    attempts.filter((attempt) => attempt.runId === run.id).map((attempt) => attempt.id),
  );
  let total = 0;
  let known = false;
  for (const turn of providerTurns) {
    if (turn.runAttemptId === null || !attemptIds.has(turn.runAttemptId)) continue;
    const usage = turn.turnTokenUsage;
    if (turnTokenUsageTotal(usage) === null || usage === undefined) continue;
    const model = usage.models?.[0] ?? run.modelSelection.model;
    const price = prices[model];
    if (price === undefined) return null;
    known = true;
    total += priceTurnUsd(usage, price);
  }
  return known ? total : null;
}

/** Input counts include cache reads and writes; omitted cache rates use the input rate. */
function priceTurnUsd(usage: TurnTokenUsage, price: UsageModelPriceOverride): number {
  const cached = usage.cachedInputTokens ?? 0;
  const written = usage.cacheCreationTokens ?? 0;
  const fresh = Math.max(0, (usage.inputTokens ?? 0) - cached - written);
  return (
    (fresh * price.inputCostPerMillionTokens +
      cached * (price.cacheReadCostPerMillionTokens ?? price.inputCostPerMillionTokens) +
      written * (price.cacheWriteCostPerMillionTokens ?? price.inputCostPerMillionTokens) +
      (usage.outputTokens ?? 0) * price.outputCostPerMillionTokens) /
    1_000_000
  );
}

function turnTokenUsageTotal(usage: TurnTokenUsage | undefined): number | null {
  if (usage === undefined || usage.usageStatus === "unavailable") return null;
  if (usage.inputTokens === undefined && usage.outputTokens === undefined) return null;
  return (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
}

interface ItemContent {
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
        label: firstLine(item.input) ?? title,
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
        label: firstLine(displayPath(item.fileName)) ?? title,
        input: paths,
        output: counts,
      };
    }
    case "file_search":
      return {
        label: item.pattern ?? title,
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
        label: item.toolName ?? title,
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

interface RowDraft {
  readonly id: string;
  readonly parentId: string | null;
  readonly kind: TraceRowKind;
  readonly turnId: string;
  readonly textItemId: string | null;
  readonly label: string;
  readonly typeLabel: string;
  readonly status: string;
  readonly live: boolean;
  readonly startedAtMs: number | null;
  readonly endedAtMs: number | null;
  readonly tokens: number | null;
  readonly costUsd: number | null;
  readonly input: string | null;
  readonly output: string | null;
  readonly ordinal: number;
  readonly children: RowDraft[];
}

function toRow(draft: RowDraft, parentId: string | null, depth: number): TraceRow {
  const durationMs =
    draft.startedAtMs !== null && draft.endedAtMs !== null
      ? Math.max(0, draft.endedAtMs - draft.startedAtMs)
      : null;
  return {
    id: draft.id,
    parentId,
    depth,
    kind: draft.kind,
    turnId: draft.turnId,
    textItemId: draft.textItemId,
    label: draft.label,
    typeLabel: draft.typeLabel,
    status: draft.status,
    live: draft.live,
    startedAtMs: draft.startedAtMs,
    endedAtMs: draft.endedAtMs,
    durationMs,
    tokens: draft.tokens,
    costUsd: draft.costUsd,
    input: draft.input,
    output: draft.output,
  };
}

function flatten(drafts: readonly RowDraft[], parentId: string | null, depth: number): TraceRow[] {
  const rows: TraceRow[] = [];
  for (const draft of drafts) {
    rows.push(toRow(draft, parentId, depth));
    rows.push(...flatten(draft.children, draft.id, depth + 1));
  }
  return rows;
}

function pickMark(
  rows: readonly TraceRow[],
  value: (row: TraceRow) => number | null,
  preferSteps: boolean,
): string | null {
  const measured = rows.filter((row) => {
    const amount = value(row);
    return amount !== null && amount > 0;
  });
  if (measured.length < 2) return null;
  const preferred = preferSteps ? measured.filter((row) => row.kind !== "turn") : measured;
  const pool = preferred.length >= 2 ? preferred : measured;
  let best: TraceRow | null = null;
  let bestValue = 0;
  for (const row of pool) {
    const amount = value(row) ?? 0;
    if (amount > bestValue) {
      best = row;
      bestValue = amount;
    }
  }
  return best?.id ?? null;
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
  resolve: MessageResolver = m,
  prices: TracePrices | null = null,
  workspaceRoot?: string,
): ThreadTrace {
  if (projection.runs.length === 0) return EMPTY_TRACE;
  const subagentsById = new Map(projection.subagents.map((agent) => [agent.id, agent]));
  const runs = [...projection.runs].sort((left, right) => left.ordinal - right.ordinal);
  const drafts: RowDraft[] = [];
  let durationMs = 0;
  let totalTokens = 0;
  let tokensKnown = false;
  let totalCost = 0;
  let costKnown = false;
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
    const tokens = runTokens(run, projection.attempts, projection.providerTurns);
    if (tokens !== null) {
      tokensKnown = true;
      totalTokens += tokens;
    }
    const costUsd = runCostUsd(run, projection.attempts, projection.providerTurns, prices);
    if (costUsd !== null) {
      costKnown = true;
      totalCost += costUsd;
    }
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
      const draft: RowDraft = {
        id: `item:${item.id}`,
        parentId: null,
        kind: item.type === "subagent" ? "subagent" : "step",
        turnId: run.id,
        textItemId: item.type === "assistant_message" || item.type === "reasoning" ? item.id : null,
        label: content.label ?? typeLabel,
        typeLabel,
        status: subagent?.status ?? item.status,
        live: liveRow,
        startedAtMs: start,
        endedAtMs: end,
        tokens: subagent?.workflow?.totalTokens ?? null,
        costUsd: null,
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
      childRows.push({
        id: `subagent:${agent.id}`,
        parentId: null,
        kind: "subagent",
        turnId: run.id,
        textItemId: null,
        label:
          firstLine(agent.title) ??
          firstLine(agent.prompt) ??
          traceItemTypeLabel("subagent", resolve),
        typeLabel: traceItemTypeLabel("subagent", resolve),
        status: agent.status,
        live: isLiveStatus(agent.status),
        startedAtMs: epoch(agent.startedAt),
        endedAtMs: epoch(agent.completedAt),
        tokens: agent.workflow?.totalTokens ?? null,
        costUsd: null,
        input: clip(agent.prompt),
        output: clip(agent.result),
        ordinal: Number.MAX_SAFE_INTEGER,
        children: [],
      });
      if (isLiveStatus(agent.status)) live = true;
    }
    childRows.sort((left, right) => left.ordinal - right.ordinal);

    const turnDraft: RowDraft = {
      id: `run:${run.id}`,
      parentId: null,
      kind: "turn",
      turnId: run.id,
      textItemId: lastAssistant?.id ?? null,
      label: turnLabel,
      typeLabel: traceItemTypeLabel("assistant_message", resolve),
      status: run.status,
      live: runLive,
      startedAtMs,
      endedAtMs,
      tokens,
      costUsd,
      input: clip(userMessage?.type === "user_message" ? userMessage.text : null),
      output: null,
      ordinal: run.ordinal,
      children: childRows,
    };
    drafts.push(turnDraft);
  }

  const rows = flatten(drafts, null, 0);
  return {
    rows,
    turnCount: runs.length,
    durationMs,
    tokens: tokensKnown ? totalTokens : null,
    costUsd: costKnown ? totalCost : null,
    reportedCost: reportedCost(projection),
    marks: {
      slowestRowId: pickMark(rows, (row) => row.durationMs, true),
      costliestRowId: pickMark(rows, (row) => row.tokens, true),
    },
    live,
  };
}

function layoutTimeBars(rows: readonly TraceRow[]): ReadonlyMap<string, TraceBar> {
  const bars = new Map<string, TraceBar>();
  const turns = rows.filter((row) => row.kind === "turn");
  let rawDuration = 0;
  for (const turn of turns) {
    rawDuration +=
      turn.startedAtMs !== null && turn.endedAtMs !== null
        ? Math.max(0, turn.endedAtMs - turn.startedAtMs)
        : 0;
  }
  const gap = rawDuration > 0 ? rawDuration * 0.006 : 0.25;
  const fallback = rawDuration > 0 ? rawDuration * 0.004 : 1;
  const blocks = new Map<string, { start: number; duration: number }>();
  let cursor = 0;
  for (const turn of turns) {
    const measured =
      turn.startedAtMs !== null && turn.endedAtMs !== null
        ? Math.max(0, turn.endedAtMs - turn.startedAtMs)
        : 0;
    const duration = measured > 0 ? measured : fallback;
    blocks.set(turn.turnId, { start: cursor, duration });
    cursor += duration + gap;
  }
  const axis = Math.max(cursor - (turns.length > 1 ? gap : 0), 1);
  const turnWindows = new Map(
    turns.map((turn) => [turn.turnId, { start: turn.startedAtMs, end: turn.endedAtMs }]),
  );

  for (const row of rows) {
    const block = blocks.get(row.turnId);
    if (block === undefined) {
      bars.set(row.id, { start: 0, size: 0 });
      continue;
    }
    if (row.kind === "turn") {
      bars.set(row.id, { start: block.start / axis, size: block.duration / axis });
      continue;
    }
    const window = turnWindows.get(row.turnId);
    const turnStart = window?.start ?? row.startedAtMs ?? block.start;
    const relativeStart =
      row.startedAtMs === null
        ? 0
        : Math.min(Math.max(row.startedAtMs - turnStart, 0), block.duration);
    const relativeEnd =
      row.endedAtMs === null
        ? relativeStart
        : Math.min(Math.max(row.endedAtMs - turnStart, 0), block.duration);
    bars.set(row.id, {
      start: (block.start + relativeStart) / axis,
      size: Math.max(0, relativeEnd - relativeStart) / axis,
    });
  }
  return bars;
}

function layoutCumulativeBars(
  rows: readonly TraceRow[],
  value: (row: TraceRow) => number | null,
): ReadonlyMap<string, TraceBar> {
  const raw = new Map<string, TraceBar>();
  let cursor = 0;
  for (const row of rows) {
    // Only a turn's own ledger feeds the running total: its steps are already inside it.
    const amount = row.kind === "turn" ? (value(row) ?? 0) : 0;
    raw.set(row.id, { start: cursor, size: Math.max(0, amount) });
    cursor += Math.max(0, amount);
  }
  const total = cursor;
  const bars = new Map<string, TraceBar>();
  for (const [id, bar] of raw) {
    bars.set(
      id,
      total > 0 ? { start: bar.start / total, size: bar.size / total } : { start: 0, size: 0 },
    );
  }
  return bars;
}

/** Bars for the visible rows, in fractions of the measure's whole. */
export function layoutTraceBars(
  rows: readonly TraceRow[],
  measure: TraceMeasure,
): ReadonlyMap<string, TraceBar> {
  if (measure === "time") return layoutTimeBars(rows);
  return layoutCumulativeBars(
    rows,
    measure === "tokens" ? (row) => row.tokens : (row) => row.costUsd,
  );
}

/** The rows a collapse state leaves on screen, in order. */
export function visibleTraceRows(
  rows: readonly TraceRow[],
  collapsed: ReadonlySet<string>,
): readonly TraceRow[] {
  if (collapsed.size === 0) return rows;
  const hiddenParents = new Set<string>();
  const visible: TraceRow[] = [];
  for (const row of rows) {
    if (row.parentId !== null && (collapsed.has(row.parentId) || hiddenParents.has(row.parentId))) {
      hiddenParents.add(row.id);
      continue;
    }
    visible.push(row);
  }
  return visible;
}
