import {
  MessageId,
  NodeId,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2Subagent,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  deriveThreadTrace,
  layoutTraceBars,
  visibleTraceRows,
  type TraceRow,
} from "./threadTrace.logic";

const THREAD = ThreadId.make("thread-1");
const PROVIDER_THREAD = ProviderThreadId.make("provider-thread-1");
const PROVIDER_INSTANCE = ProviderInstanceId.make("claude");
const at = (iso: string) => DateTime.makeUnsafe(iso);

function makeItem(input: {
  readonly id: string;
  readonly type: string;
  readonly ordinal?: number;
  readonly runId?: string;
  readonly parentItemId?: string | null;
  readonly status?: string;
  readonly startedAt?: string | null;
  readonly completedAt?: string | null;
  readonly title?: string | null;
  readonly extra?: Record<string, unknown>;
}): OrchestrationV2TurnItem {
  return {
    id: TurnItemId.make(input.id),
    threadId: THREAD,
    runId: RunId.make(input.runId ?? "run-1"),
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: input.parentItemId ? TurnItemId.make(input.parentItemId) : null,
    ordinal: input.ordinal ?? 0,
    status: input.status ?? "completed",
    title: input.title ?? null,
    startedAt: input.startedAt ? at(input.startedAt) : null,
    completedAt: input.completedAt ? at(input.completedAt) : null,
    updatedAt: at("2026-01-01T00:10:00Z"),
    type: input.type,
    ...input.extra,
  } as unknown as OrchestrationV2TurnItem;
}

function userMessage(runId: string, text: string, ordinal = 0): OrchestrationV2TurnItem {
  return makeItem({
    id: `user-${runId}`,
    type: "user_message",
    runId,
    ordinal,
    extra: { messageId: MessageId.make(`message-${runId}`), text, attachments: [] },
  });
}

function assistantMessage(
  runId: string,
  id: string,
  ordinal: number,
  times: { start: string; end: string },
): OrchestrationV2TurnItem {
  return makeItem({
    id,
    type: "assistant_message",
    runId,
    ordinal,
    startedAt: times.start,
    completedAt: times.end,
    extra: { messageId: MessageId.make(`message-${id}`), streaming: false },
  });
}

function makeRun(input: {
  readonly id: string;
  readonly ordinal: number;
  readonly startedAt?: string | null;
  readonly completedAt?: string | null;
  readonly status?: OrchestrationV2Run["status"];
}): OrchestrationV2Run {
  return {
    id: RunId.make(input.id),
    threadId: THREAD,
    ordinal: input.ordinal,
    providerInstanceId: PROVIDER_INSTANCE,
    modelSelection: { instanceId: PROVIDER_INSTANCE, model: "claude-sonnet-5" },
    providerThreadId: PROVIDER_THREAD,
    userMessageId: MessageId.make(`message-${input.id}`),
    rootNodeId: null,
    activeAttemptId: null,
    status: input.status ?? "completed",
    requestedAt: at(input.startedAt ?? "2026-01-01T00:00:00Z"),
    startedAt: input.startedAt ? at(input.startedAt) : null,
    completedAt: input.completedAt ? at(input.completedAt) : null,
    checkpointId: null,
    contextHandoffId: null,
  } as OrchestrationV2Run;
}

function makeAttempt(runId: string): OrchestrationV2RunAttempt {
  return {
    id: RunAttemptId.make(`attempt-${runId}`),
    runId: RunId.make(runId),
    attemptOrdinal: 1,
    rootNodeId: NodeId.make(`node-${runId}`),
    providerInstanceId: PROVIDER_INSTANCE,
    providerThreadId: PROVIDER_THREAD,
    providerTurnId: null,
    reason: "initial",
    status: "completed",
    startedAt: null,
    completedAt: null,
  } as OrchestrationV2RunAttempt;
}

function makeProviderTurn(input: {
  readonly id: string;
  readonly runId: string;
  readonly ordinal: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cachedInputTokens?: number;
  readonly usedTokens?: number;
}): OrchestrationV2ProviderTurn {
  return {
    id: ProviderTurnId.make(input.id),
    providerThreadId: PROVIDER_THREAD,
    nodeId: NodeId.make(`node-${input.runId}`),
    runAttemptId: RunAttemptId.make(`attempt-${input.runId}`),
    nativeTurnRef: null,
    ordinal: input.ordinal,
    status: "completed",
    startedAt: null,
    completedAt: null,
    turnTokenUsage: {
      usageScope: "main_agent",
      usageStatus: "complete",
      inputTokens: input.inputTokens ?? 0,
      outputTokens: input.outputTokens ?? 0,
      ...(input.cachedInputTokens === undefined
        ? {}
        : { cachedInputTokens: input.cachedInputTokens }),
      hasSubagents: false,
    },
    ...(input.usedTokens === undefined
      ? {}
      : { tokenUsage: { usedTokens: input.usedTokens, updatedAt: at("2026-01-01T00:00:00Z") } }),
  } as unknown as OrchestrationV2ProviderTurn;
}

function makeSubagent(input: {
  readonly id: string;
  readonly runId: string;
  readonly title?: string;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly status?: OrchestrationV2Subagent["status"];
  readonly totalTokens?: number;
}): OrchestrationV2Subagent {
  return {
    id: NodeId.make(input.id),
    threadId: THREAD,
    runId: RunId.make(input.runId),
    parentNodeId: NodeId.make("parent-node"),
    origin: "provider_native",
    createdBy: { type: "user" },
    driver: "claude",
    providerInstanceId: PROVIDER_INSTANCE,
    providerThreadId: null,
    childThreadId: null,
    nativeTaskRef: null,
    prompt: "Do the thing",
    title: input.title ?? null,
    model: null,
    status: input.status ?? "completed",
    result: "done",
    startedAt: at(input.startedAt),
    completedAt: at(input.completedAt),
    updatedAt: at(input.completedAt),
    ...(input.totalTokens === undefined
      ? {}
      : { workflow: { phases: [], agents: [], totalTokens: input.totalTokens } }),
  } as unknown as OrchestrationV2Subagent;
}

function makeProjection(input: {
  readonly runs: readonly OrchestrationV2Run[];
  readonly items: readonly OrchestrationV2TurnItem[];
  readonly providerTurns?: readonly OrchestrationV2ProviderTurn[];
  readonly subagents?: readonly OrchestrationV2Subagent[];
}) {
  return {
    runs: input.runs,
    attempts: input.runs.map((run) => makeAttempt(run.id)),
    providerTurns: input.providerTurns ?? [],
    subagents: input.subagents ?? [],
    providerThreads: [],
    visibleTurnItems: input.items.map((item, position) => ({
      position,
      visibility: "local" as const,
      sourceThreadId: THREAD,
      sourceItemId: item.id,
      item,
    })),
    thread: { activeProviderThreadId: null },
  } as unknown as Parameters<typeof deriveThreadTrace>[0];
}

const NOW = Date.parse("2026-01-01T00:20:00Z");

describe("deriveThreadTrace", () => {
  it("makes a turn row per run and hangs its steps beneath it", () => {
    const trace = deriveThreadTrace(
      makeProjection({
        runs: [
          makeRun({
            id: "run-1",
            ordinal: 1,
            startedAt: "2026-01-01T00:00:00Z",
            completedAt: "2026-01-01T00:00:10Z",
          }),
          makeRun({
            id: "run-2",
            ordinal: 2,
            startedAt: "2026-01-01T00:01:00Z",
            completedAt: "2026-01-01T00:01:10Z",
          }),
        ],
        items: [
          userMessage("run-1", "Fix the parser"),
          assistantMessage("run-1", "assistant-1", 1, {
            start: "2026-01-01T00:00:00Z",
            end: "2026-01-01T00:00:04Z",
          }),
          makeItem({
            id: "command-1",
            type: "command_execution",
            runId: "run-1",
            ordinal: 2,
            startedAt: "2026-01-01T00:00:04Z",
            completedAt: "2026-01-01T00:00:09Z",
            extra: { input: "pnpm test", output: "ok" },
          }),
          userMessage("run-2", "Ship it"),
          assistantMessage("run-2", "assistant-2", 1, {
            start: "2026-01-01T00:01:00Z",
            end: "2026-01-01T00:01:08Z",
          }),
          assistantMessage("run-2", "assistant-3", 2, {
            start: "2026-01-01T00:01:08Z",
            end: "2026-01-01T00:01:10Z",
          }),
        ],
      }),
      NOW,
    );

    expect(trace.turnCount).toBe(2);
    expect(trace.rows.map((row) => [row.kind, row.depth, row.label])).toEqual([
      ["turn", 0, "Fix the parser"],
      ["step", 1, "Response"],
      ["step", 1, "pnpm test"],
      ["turn", 0, "Ship it"],
      ["step", 1, "Response"],
      ["step", 1, "Response"],
    ]);
    expect(trace.rows[1]?.parentId).toBe(trace.rows[0]?.id);
    expect(trace.rows[0]?.textItemId).toBe("assistant-1");
    expect(trace.rows[0]?.input).toBe("Fix the parser");
    expect(trace.rows[2]?.input).toBe("pnpm test");
    expect(trace.durationMs).toBe(20_000);
  });

  it("nests a step under the step that owns it", () => {
    const trace = deriveThreadTrace(
      makeProjection({
        runs: [makeRun({ id: "run-1", ordinal: 1, startedAt: "2026-01-01T00:00:00Z" })],
        items: [
          makeItem({
            id: "subagent-item",
            type: "subagent",
            ordinal: 1,
            startedAt: "2026-01-01T00:00:00Z",
            completedAt: "2026-01-01T00:00:05Z",
            extra: {
              subagentId: NodeId.make("agent-1"),
              origin: "app_owned",
              driver: "muse",
              providerInstanceId: PROVIDER_INSTANCE,
              childThreadId: null,
              prompt: "Write the docs",
              result: "written",
            },
          }),
          makeItem({
            id: "child-tool",
            type: "command_execution",
            parentItemId: "subagent-item",
            ordinal: 2,
            startedAt: "2026-01-01T00:00:01Z",
            completedAt: "2026-01-01T00:00:02Z",
            extra: { input: "git status" },
          }),
        ],
      }),
      NOW,
    );

    const subagent = trace.rows.find((row) => row.id === "item:subagent-item");
    const tool = trace.rows.find((row) => row.id === "item:child-tool");
    expect(subagent?.kind).toBe("subagent");
    expect(subagent?.label).toBe("Write the docs");
    expect(tool?.depth).toBe(2);
    expect(tool?.parentId).toBe(subagent?.id);
  });

  it("sums provider turn usage through the run's attempts and ignores context pressure", () => {
    const trace = deriveThreadTrace(
      makeProjection({
        runs: [
          makeRun({ id: "run-1", ordinal: 1, startedAt: "2026-01-01T00:00:00Z" }),
          makeRun({ id: "run-2", ordinal: 2, startedAt: "2026-01-01T00:01:00Z" }),
        ],
        items: [userMessage("run-1", "One"), userMessage("run-2", "Two")],
        providerTurns: [
          makeProviderTurn({
            id: "turn-1",
            runId: "run-1",
            ordinal: 1,
            inputTokens: 100,
            outputTokens: 50,
            usedTokens: 900_000,
          }),
          makeProviderTurn({ id: "turn-2", runId: "run-2", ordinal: 2, inputTokens: 30 }),
          makeProviderTurn({ id: "turn-3", runId: "run-2", ordinal: 3, outputTokens: 20 }),
        ],
      }),
      NOW,
    );

    expect(trace.tokens).toBe(200);
    expect(trace.rows.filter((row) => row.kind === "turn").map((row) => row.tokens)).toEqual([
      150, 50,
    ]);
  });

  it("prices each turn from the user's per-model prices, cache reads at their own rate", () => {
    const projection = makeProjection({
      runs: [
        makeRun({ id: "run-1", ordinal: 1, startedAt: "2026-01-01T00:00:00Z" }),
        makeRun({ id: "run-2", ordinal: 2, startedAt: "2026-01-01T00:01:00Z" }),
      ],
      items: [userMessage("run-1", "One"), userMessage("run-2", "Two")],
      providerTurns: [
        makeProviderTurn({
          id: "turn-1",
          runId: "run-1",
          ordinal: 1,
          inputTokens: 1_000_000,
          cachedInputTokens: 600_000,
          outputTokens: 100_000,
        }),
        makeProviderTurn({ id: "turn-2", runId: "run-2", ordinal: 2, outputTokens: 1_000_000 }),
      ],
    });
    const prices = {
      "claude-sonnet-5": {
        inputCostPerMillionTokens: 0.075,
        outputCostPerMillionTokens: 0.3,
        cacheReadCostPerMillionTokens: 0.003,
      },
    };

    const trace = deriveThreadTrace(projection, NOW, undefined, prices);
    const turnCosts = trace.rows.filter((row) => row.kind === "turn").map((row) => row.costUsd);

    // 400k fresh at 0.075 + 600k cached at 0.003 + 100k out at 0.3
    expect(turnCosts[0]).toBeCloseTo(0.0618, 10);
    expect(turnCosts[1]).toBeCloseTo(0.3, 10);
    expect(trace.costUsd).toBeCloseTo(0.3618, 10);
    expect(deriveThreadTrace(projection, NOW, undefined, {}).costUsd).toBeNull();
  });

  it("leaves tokens unknown when the provider reports none", () => {
    const trace = deriveThreadTrace(
      makeProjection({
        runs: [makeRun({ id: "run-1", ordinal: 1, startedAt: "2026-01-01T00:00:00Z" })],
        items: [userMessage("run-1", "One")],
      }),
      NOW,
    );

    expect(trace.tokens).toBeNull();
    expect(trace.rows[0]?.tokens).toBeNull();
  });

  it("counts a running turn up to now", () => {
    const trace = deriveThreadTrace(
      makeProjection({
        runs: [
          makeRun({
            id: "run-1",
            ordinal: 1,
            status: "running",
            startedAt: "2026-01-01T00:20:00Z",
          }),
        ],
        items: [userMessage("run-1", "Still going")],
      }),
      NOW + 7_000,
    );

    expect(trace.live).toBe(true);
    expect(trace.rows[0]?.live).toBe(true);
    expect(trace.rows[0]?.durationMs).toBe(7_000);
  });

  it("marks the slowest step and the step with the most tokens", () => {
    const trace = deriveThreadTrace(
      makeProjection({
        runs: [
          makeRun({ id: "run-1", ordinal: 1, startedAt: "2026-01-01T00:00:00Z" }),
          makeRun({ id: "run-2", ordinal: 2, startedAt: "2026-01-01T00:01:00Z" }),
        ],
        items: [
          userMessage("run-1", "One"),
          makeItem({
            id: "fast",
            type: "command_execution",
            runId: "run-1",
            ordinal: 1,
            startedAt: "2026-01-01T00:00:00Z",
            completedAt: "2026-01-01T00:00:01Z",
            extra: { input: "ls" },
          }),
          makeItem({
            id: "slow",
            type: "command_execution",
            runId: "run-1",
            ordinal: 2,
            startedAt: "2026-01-01T00:00:01Z",
            completedAt: "2026-01-01T00:00:21Z",
            extra: { input: "pnpm build" },
          }),
          userMessage("run-2", "Two"),
          makeItem({
            id: "agent-item",
            type: "subagent",
            runId: "run-2",
            ordinal: 1,
            startedAt: "2026-01-01T00:01:00Z",
            completedAt: "2026-01-01T00:01:05Z",
            extra: {
              subagentId: NodeId.make("agent-1"),
              origin: "app_owned",
              driver: "muse",
              providerInstanceId: PROVIDER_INSTANCE,
              childThreadId: null,
              prompt: "Wide job",
              result: "done",
            },
          }),
        ],
        providerTurns: [
          makeProviderTurn({ id: "turn-1", runId: "run-1", ordinal: 1, inputTokens: 500 }),
          makeProviderTurn({ id: "turn-2", runId: "run-2", ordinal: 2, inputTokens: 700 }),
        ],
        subagents: [
          makeSubagent({
            id: "agent-1",
            runId: "run-2",
            title: "Wide job",
            startedAt: "2026-01-01T00:01:00Z",
            completedAt: "2026-01-01T00:01:05Z",
            totalTokens: 900,
          }),
        ],
      }),
      NOW,
    );

    expect(trace.marks.slowestRowId).toBe("item:slow");
    expect(trace.marks.costliestRowId).toBe("item:agent-item");
    expect(trace.rows.find((row) => row.id === "item:agent-item")?.tokens).toBe(900);
  });
});

describe("layoutTraceBars", () => {
  it("lays turns side by side and leaves idle time between them out", () => {
    const trace = deriveThreadTrace(
      makeProjection({
        runs: [
          makeRun({
            id: "run-1",
            ordinal: 1,
            startedAt: "2026-01-01T00:00:00Z",
            completedAt: "2026-01-01T00:00:10Z",
          }),
          makeRun({
            id: "run-2",
            ordinal: 2,
            startedAt: "2026-01-01T00:10:00Z",
            completedAt: "2026-01-01T00:10:10Z",
          }),
        ],
        items: [
          userMessage("run-1", "One"),
          makeItem({
            id: "step",
            type: "command_execution",
            runId: "run-1",
            ordinal: 1,
            startedAt: "2026-01-01T00:00:02Z",
            completedAt: "2026-01-01T00:00:06Z",
            extra: { input: "pnpm test" },
          }),
          userMessage("run-2", "Two"),
        ],
      }),
      NOW,
    );

    const bars = layoutTraceBars(trace.rows, "time");
    const first = bars.get("run:run-1")!;
    const second = bars.get("run:run-2")!;
    const step = bars.get("item:step")!;

    expect(first.start).toBeCloseTo(0, 5);
    expect(first.start + first.size).toBeLessThan(second.start);
    expect(second.start + second.size).toBeCloseTo(1, 5);
    expect(step.start).toBeGreaterThanOrEqual(first.start);
    expect(step.start + step.size).toBeLessThanOrEqual(first.start + first.size);
    expect(step.size).toBeGreaterThan(0);
  });

  it("steps token bars across cumulatively to the total", () => {
    const trace = deriveThreadTrace(
      makeProjection({
        runs: [
          makeRun({ id: "run-1", ordinal: 1, startedAt: "2026-01-01T00:00:00Z" }),
          makeRun({ id: "run-2", ordinal: 2, startedAt: "2026-01-01T00:01:00Z" }),
        ],
        items: [userMessage("run-1", "One"), userMessage("run-2", "Two")],
        providerTurns: [
          makeProviderTurn({ id: "turn-1", runId: "run-1", ordinal: 1, inputTokens: 100 }),
          makeProviderTurn({ id: "turn-2", runId: "run-2", ordinal: 2, outputTokens: 300 }),
        ],
      }),
      NOW,
    );

    const bars = layoutTraceBars(trace.rows, "tokens");
    expect(bars.get("run:run-1")).toEqual({ start: 0, size: 0.25 });
    expect(bars.get("run:run-2")?.start).toBeCloseTo(0.25, 5);
    expect(bars.get("run:run-2")?.size).toBeCloseTo(0.75, 5);
  });

  it("steps cost bars the same way when a provider reports cost", () => {
    const rows = [
      row({ id: "a", kind: "turn", costUsd: 0.25 }),
      row({ id: "b", kind: "turn", costUsd: 0.75 }),
    ];

    const bars = layoutTraceBars(rows, "cost");
    expect(bars.get("a")).toEqual({ start: 0, size: 0.25 });
    expect(bars.get("b")?.start).toBeCloseTo(0.25, 5);
    expect(bars.get("b")?.size).toBeCloseTo(0.75, 5);
  });
});

describe("visibleTraceRows", () => {
  it("hides everything under a collapsed row", () => {
    const rows = [
      row({ id: "turn", kind: "turn", parentId: null, depth: 0 }),
      row({ id: "step", kind: "step", parentId: "turn", depth: 1 }),
      row({ id: "child", kind: "step", parentId: "step", depth: 2 }),
      row({ id: "turn-2", kind: "turn", parentId: null, depth: 0 }),
    ];

    expect(visibleTraceRows(rows, new Set(["turn"])).map((entry) => entry.id)).toEqual([
      "turn",
      "turn-2",
    ]);
    expect(visibleTraceRows(rows, new Set(["step"])).map((entry) => entry.id)).toEqual([
      "turn",
      "step",
      "turn-2",
    ]);
    expect(visibleTraceRows(rows, new Set()).map((entry) => entry.id)).toEqual([
      "turn",
      "step",
      "child",
      "turn-2",
    ]);
  });
});

function row(input: Partial<TraceRow> & { readonly id: string }): TraceRow {
  return {
    parentId: null,
    depth: 0,
    kind: "turn",
    turnId: input.id,
    textItemId: null,
    label: input.id,
    typeLabel: "Turn",
    status: "completed",
    live: false,
    startedAtMs: 0,
    endedAtMs: 0,
    durationMs: 0,
    tokens: null,
    costUsd: null,
    input: null,
    output: null,
    ...input,
  };
}
