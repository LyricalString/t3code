import {
  MessageId,
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ProviderTurn,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2Subagent,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { TurnRequestTokenUsage } from "@t3tools/contracts/providerRuntime";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  commandHead,
  costLedger,
  majorSinks,
  distinctLabels,
  deriveThreadTrace,
  foldedAxis,
  traceSinks,
  turnLanes,
  type ThreadTrace,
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
  readonly status?: OrchestrationV2ProviderTurn["status"];
  readonly usageStatus?: "complete" | "partial" | "unavailable";
  readonly models?: readonly string[];
  readonly requests?: readonly TurnRequestTokenUsage[];
}): OrchestrationV2ProviderTurn {
  const common = {
    usageScope: "main_agent" as const,
    hasSubagents: false,
    ...(input.models === undefined ? {} : { models: [...input.models] }),
    ...(input.requests === undefined ? {} : { requests: [...input.requests] }),
  };
  return {
    id: ProviderTurnId.make(input.id),
    providerThreadId: PROVIDER_THREAD,
    nodeId: NodeId.make(`node-${input.runId}`),
    runAttemptId: RunAttemptId.make(`attempt-${input.runId}`),
    nativeTurnRef: null,
    ordinal: input.ordinal,
    status: input.status ?? "completed",
    startedAt: null,
    completedAt: null,
    turnTokenUsage:
      input.usageStatus === "unavailable"
        ? { ...common, usageStatus: "unavailable" as const }
        : {
            ...common,
            usageStatus: input.usageStatus ?? ("complete" as const),
            inputTokens: input.inputTokens ?? 0,
            outputTokens: input.outputTokens ?? 0,
            ...(input.cachedInputTokens === undefined
              ? {}
              : { cachedInputTokens: input.cachedInputTokens }),
          },
    ...(input.usedTokens === undefined
      ? {}
      : { tokenUsage: { usedTokens: input.usedTokens, updatedAt: at("2026-01-01T00:00:00Z") } }),
  } as unknown as OrchestrationV2ProviderTurn;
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

  it("credits a delegated sub-agent with its own thread's time, tokens, and cost", () => {
    const child = {
      activeMs: 90_000,
      tokens: 5_000,
      costUsd: 0.42,
      stepCount: 3,
      rows: [],
    } as unknown as ThreadTrace;
    const trace = deriveThreadTrace(
      makeProjection({
        runs: [makeRun({ id: "run-1", ordinal: 1, startedAt: "2026-01-01T00:00:00Z" })],
        items: [],
        subagents: [
          {
            id: NodeId.make("agent-1"),
            runId: RunId.make("run-1"),
            origin: "app_owned",
            childThreadId: ThreadId.make("child-thread"),
            prompt: "Review the diff\nand report",
            title: "Review",
            model: "deepseek-v4",
            status: "completed",
            startedAt: at("2026-01-01T00:00:00Z"),
            completedAt: at("2026-01-01T00:05:00Z"),
          } as unknown as OrchestrationV2Subagent,
        ],
      }),
      NOW,
      undefined,
      null,
      undefined,
      new Map([["child-thread", child]]),
    );

    expect(trace.agents).toMatchObject([
      {
        label: "Review",
        task: "Review the diff",
        model: "deepseek-v4",
        delegated: true,
        activeMs: 90_000,
        tokens: 5_000,
        costUsd: 0.42,
        stepCount: 3,
      },
    ]);
    expect(trace.rows.find((row) => row.kind === "subagent")?.costUsd).toBe(0.42);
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

  it("splits a mixed-model thread by each turn's model requests", () => {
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
          inputTokens: 1_500,
          cachedInputTokens: 500,
          outputTokens: 100,
          models: ["deepseek-4-1-flash-1017"],
          requests: [
            {
              id: "req-1",
              model: "deepseek-4-1-flash-1017",
              inputTokens: 1_000,
              cachedInputTokens: 500,
              outputTokens: 100,
            },
          ],
        }),
        makeProviderTurn({
          id: "turn-2",
          runId: "run-2",
          ordinal: 2,
          inputTokens: 200,
          outputTokens: 50,
          models: ["claude-opus-5-5"],
          requests: [
            {
              id: "req-2",
              model: "claude-opus-5-5",
              inputTokens: 200,
              outputTokens: 50,
            },
          ],
        }),
      ],
    });
    const prices = {
      "deepseek-4-1-flash-1017": {
        inputCostPerMillionTokens: 0.1,
        outputCostPerMillionTokens: 0.2,
        cacheReadCostPerMillionTokens: 0.01,
      },
      "claude-opus-5-5": {
        inputCostPerMillionTokens: 1,
        outputCostPerMillionTokens: 2,
      },
    };

    const trace = deriveThreadTrace(projection, NOW, undefined, prices);

    expect(trace.models.map((model) => model.model)).toEqual([
      "deepseek-4-1-flash-1017",
      "claude-opus-5-5",
    ]);
    expect(trace.models.map((model) => model.tokens)).toEqual([1_600, 250]);
    expect(trace.models[0]?.costUsd).toBeCloseTo((1_000 * 0.1 + 500 * 0.01 + 100 * 0.2) / 1e6, 12);
    expect(trace.models[1]?.costUsd).toBeCloseTo((200 * 1 + 50 * 2) / 1e6, 12);
    expect(trace.requestCount).toBe(2);
    const turn = trace.rows.find((row) => row.id === "run:run-1");
    expect(turn?.requests?.map((request) => request.id)).toEqual(["req-1"]);
    expect(turn?.requests?.[0]?.costUsd).toBeCloseTo(
      (1_000 * 0.1 + 500 * 0.01 + 100 * 0.2) / 1e6,
      12,
    );
  });

  it("keeps unpriced tokens out of cost without hiding the priced models", () => {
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
          inputTokens: 1_000,
          outputTokens: 100,
          models: ["priced-model"],
        }),
        makeProviderTurn({
          id: "turn-2",
          runId: "run-2",
          ordinal: 2,
          inputTokens: 2_000,
          outputTokens: 200,
          models: ["unpriced-model"],
        }),
      ],
    });
    const prices = {
      "priced-model": {
        inputCostPerMillionTokens: 1,
        outputCostPerMillionTokens: 2,
      },
    };

    const trace = deriveThreadTrace(projection, NOW, undefined, prices);

    expect(trace.costUsd).toBeCloseTo((1_000 * 1 + 100 * 2) / 1e6, 12);
    expect(trace.unpricedTokens).toBe(2_200);
    expect(trace.models.find((model) => model.model === "unpriced-model")?.costUsd).toBeNull();
    expect(trace.tokens).toBe(3_300);
  });

  it("falls back to request totals when the provider reports no turn usage", () => {
    const trace = deriveThreadTrace(
      makeProjection({
        runs: [makeRun({ id: "run-1", ordinal: 1, startedAt: "2026-01-01T00:00:00Z" })],
        items: [userMessage("run-1", "One")],
        providerTurns: [
          makeProviderTurn({
            id: "turn-1",
            runId: "run-1",
            ordinal: 1,
            usageStatus: "unavailable",
            requests: [
              { id: "req-1", model: "some-model", inputTokens: 500, outputTokens: 50 },
              { id: "req-2", model: "some-model", inputTokens: 700, outputTokens: 70 },
            ],
          }),
        ],
      }),
      NOW,
    );

    expect(trace.tokens).toBe(1_320);
    expect(trace.requestCount).toBe(2);
    expect(trace.rows[0]?.tokens).toBe(1_320);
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

  it("splits a turn's time by what its steps did, counting parallel steps once", () => {
    const trace = deriveThreadTrace(
      makeProjection({
        runs: [
          makeRun({
            id: "run-1",
            ordinal: 1,
            startedAt: "2026-01-01T00:00:00Z",
            completedAt: "2026-01-01T00:00:20Z",
          }),
        ],
        items: [
          userMessage("run-1", "One"),
          makeItem({
            id: "build",
            type: "command_execution",
            ordinal: 1,
            startedAt: "2026-01-01T00:00:02Z",
            completedAt: "2026-01-01T00:00:08Z",
            extra: { input: "pnpm build" },
          }),
          makeItem({
            id: "lint",
            type: "command_execution",
            ordinal: 2,
            startedAt: "2026-01-01T00:00:04Z",
            completedAt: "2026-01-01T00:00:10Z",
            extra: { input: "pnpm lint" },
          }),
          makeItem({
            id: "edit",
            type: "file_change",
            ordinal: 3,
            startedAt: "2026-01-01T00:00:12Z",
            completedAt: "2026-01-01T00:00:14Z",
            extra: { fileName: "/elsewhere/repo/src/deep/nested/file.ts" },
          }),
        ],
      }),
      NOW,
    );

    const turn = trace.rows[0];
    expect(turn?.durationMs).toBe(20_000);
    // 20s turn - (2s→10s commands + 12s→14s edit) leaves 10s of model time.
    expect(turn?.timeParts).toEqual([
      { category: "command", ms: 12_000, count: 2 },
      { category: "model", ms: 10_000, count: 0 },
      { category: "edit", ms: 2_000, count: 1 },
    ]);
    expect(trace.rows.find((row) => row.id === "item:edit")?.label).toBe("…/nested/file.ts");
  });

  it("makes commands and paths short relative to the workspace", () => {
    const trace = deriveThreadTrace(
      makeProjection({
        runs: [makeRun({ id: "run-1", ordinal: 1, startedAt: "2026-01-01T00:00:00Z" })],
        items: [
          makeItem({
            id: "cmd",
            type: "command_execution",
            ordinal: 1,
            extra: { input: "cd /work/repo && cat /work/repo/src/a.ts /var/lib/x/y/z/w.log" },
          }),
        ],
      }),
      NOW,
      undefined,
      null,
      "/work/repo",
    );

    expect(trace.rows[1]?.label).toBe("cat src/a.ts …/z/w.log");
  });
});

function row(input: Partial<TraceRow> & Pick<TraceRow, "id">): TraceRow {
  return {
    parentId: null,
    depth: 1,
    kind: "step",
    category: "command",
    turnId: "run-1",
    textItemId: null,
    label: input.id,
    typeLabel: "Command",
    group: input.id,
    status: "completed",
    live: false,
    startedAtMs: null,
    endedAtMs: null,
    durationMs: null,
    activeMs: null,
    subagentId: null,
    tokens: null,
    costUsd: null,
    usage: null,
    costParts: null,
    requests: null,
    unpricedTokens: 0,
    timeParts: null,
    input: null,
    output: null,
    ...input,
  };
}

const TURN = row({ id: "turn", depth: 0, kind: "turn", startedAtMs: 1_000, endedAtMs: 2_000 });

describe("foldedAxis", () => {
  it("cuts long quiet stretches out of a turn's clock and marks where", () => {
    const hour = 60 * 60_000;
    const turn = row({ id: "turn", depth: 0, kind: "turn", startedAtMs: 0, endedAtMs: hour });
    const steps = [
      row({ id: "a", startedAtMs: 0, endedAtMs: 60_000 }),
      row({ id: "b", startedAtMs: hour - 60_000, endedAtMs: hour }),
    ];
    const axis = foldedAxis(turn, steps);

    expect(axis?.totalMs).toBe(120_000);
    expect(axis?.breaks).toEqual([{ at: 0.5, ms: hour - 120_000 }]);
    expect(axis?.place(hour - 30_000)).toBe(0.75);
  });
});

describe("turnLanes", () => {
  it("puts repeated runs of one command on one lane and folds minor kinds away", () => {
    const turn = row({ id: "turn", depth: 0, kind: "turn", startedAtMs: 0, endedAtMs: 4_000 });
    const steps = [
      row({ id: "t1", group: "bun test", startedAtMs: 1_000, endedAtMs: 2_000, durationMs: 1_000 }),
      row({ id: "t2", group: "bun test", startedAtMs: 3_000, endedAtMs: 4_000, durationMs: 1_000 }),
      row({ id: "ls", group: "ls", startedAtMs: 0, endedAtMs: 50, durationMs: 50 }),
      row({
        id: "x",
        group: "false",
        startedAtMs: 50,
        endedAtMs: 60,
        durationMs: 10,
        status: "failed",
      }),
    ];
    const axis = foldedAxis(turn, steps);
    if (axis === null) throw new Error("no axis");
    const { lanes, minor } = turnLanes(steps, axis);

    expect(lanes.map((lane) => lane.sink.label)).toEqual(["false", "bun test"]);
    expect(lanes[1]?.marks.map((mark) => mark.start)).toEqual([0.25, 0.75]);
    expect(minor.map((sink) => sink.label)).toEqual(["ls"]);
    expect(turnLanes(steps, axis, true).lanes).toHaveLength(lanes.length + 1);
  });
});

describe("commandHead", () => {
  it("keeps the program and subcommands, dropping cd, env, flags, and paths", () => {
    expect(commandHead("cd /work/repo && bun run dy test src/a.test.ts")).toBe("bun run dy test");
    expect(commandHead("git -C repo status")).toBe("git status");
    expect(commandHead("head -n 5 notes")).toBe("head notes");
    expect(commandHead("CI=1 git -C /work/repo status --short")).toBe("git status");
    expect(commandHead("rg -n 'foo' src | head")).toBe("rg");
    expect(commandHead("ls")).toBe("ls");
    expect(
      commandHead("W=/work/wt; bun --cwd=$W --no-env-file run --silent dy test packages/a.test.ts"),
    ).toBe("bun run dy test");
    expect(commandHead("W=/work/wt; git -C $W log --oneline -3; git -C $W status")).toBe("git log");
    expect(commandHead("python3 coordinador list 2>&1")).toBe("python3 coordinador list");
    expect(commandHead("git diff 96c20f8ca4 918808bbd5")).toBe("git diff");
    expect(commandHead("python3 coordinador note F1-05 'done'")).toBe("python3 coordinador note");
    expect(commandHead("npm run build2")).toBe("npm run build2");
    expect(commandHead("kill -9 1234")).toBe("kill");
  });
});

describe("traceSinks", () => {
  it("sums top-level steps by what they ran, biggest first, slowest step first", () => {
    const sinks = traceSinks([
      TURN,
      row({ id: "a", group: "bun test", durationMs: 100 }),
      row({ id: "b", group: "bun test", durationMs: 300, status: "failed" }),
      row({ id: "c", group: "git status", durationMs: 250 }),
      row({ id: "d", group: "bun test", category: "edit", durationMs: 50 }),
      row({ id: "nested", group: "git status", depth: 2, durationMs: 1_000 }),
    ]);

    expect(sinks.map((sink) => [sink.label, sink.category, sink.count, sink.totalMs])).toEqual([
      ["bun test", "command", 2, 400],
      ["git status", "command", 1, 250],
      ["bun test", "edit", 1, 50],
    ]);
    expect(sinks[0]?.failed).toBe(1);
    expect(sinks[0]?.steps.map((step) => step.id)).toEqual(["b", "a"]);
  });

  it("leaves out the call that dispatched a sub-agent next to the sub-agent itself", () => {
    const dispatch = row({ id: "call", group: "mcp__t3-code__delegate_task", category: "tool" });
    const agent = row({ id: "agent", group: "Refute", category: "subagent", durationMs: 60_000 });

    expect(traceSinks([dispatch, agent]).map((sink) => sink.label)).toEqual(["Refute"]);
    const acpDispatch = row({ id: "acp", group: "t3-code.delegate_task", category: "tool" });
    expect(traceSinks([acpDispatch, agent]).map((sink) => sink.label)).toEqual(["Refute"]);
    const failedDispatch = { ...dispatch, id: "failed", status: "failed" };
    expect(traceSinks([failedDispatch, agent]).map((sink) => sink.label)).toEqual([
      "Refute",
      "mcp__t3-code__delegate_task",
    ]);
    expect(traceSinks([dispatch]).map((sink) => sink.label)).toEqual([
      "mcp__t3-code__delegate_task",
    ]);
  });
});

describe("majorSinks", () => {
  it("keeps failures and big sinks, and still folds when nothing has a duration", () => {
    const sink = (totalMs: number, failed = 0) => ({ totalMs, failed });
    expect(majorSinks([sink(1_000), sink(10), sink(5, 1)])).toEqual([sink(1_000), sink(5, 1)]);
    expect(majorSinks([sink(0), sink(0), sink(0, 1)])).toEqual([sink(0), sink(0, 1)]);
  });
});

describe("distinctLabels", () => {
  it("trims a long shared prefix down to the part that differs", () => {
    expect(
      distinctLabels([
        "bun --cwd=/work/repo run --silent dy test apps/api/a.test.ts",
        "bun --cwd=/work/repo run --silent dy test apps/web/b.test.ts",
      ]),
    ).toEqual(["… apps/api/a.test.ts", "… apps/web/b.test.ts"]);
  });

  it("keeps labels whose shared prefix is short", () => {
    const labels = ["git add src/a.ts", "git add src/b.ts"];
    expect(distinctLabels(labels)).toBe(labels);
    expect(distinctLabels(["only one"])).toEqual(["only one"]);
  });
});

describe("costLedger", () => {
  it("splits a request across the tools it called, so shares add up to the total", () => {
    const projection = makeProjection({
      runs: [makeRun({ id: "run-1", ordinal: 1, startedAt: "2026-01-01T00:00:00Z" })],
      items: [userMessage("run-1", "One")],
      providerTurns: [
        makeProviderTurn({
          id: "turn-1",
          runId: "run-1",
          ordinal: 1,
          requests: [
            {
              id: "req-1",
              model: "m",
              inputTokens: 300,
              outputTokens: 0,
              tools: ["Read", "Read", "Bash"],
            },
            { id: "req-2", model: "m", inputTokens: 100, outputTokens: 0 },
          ],
        }),
      ],
    });
    const prices = { m: { inputCostPerMillionTokens: 1, outputCostPerMillionTokens: 1 } };
    const trace = deriveThreadTrace(projection, NOW, undefined, prices);

    const groups = costLedger(trace.rows, "tool", "cost");

    expect(groups.map((group) => [group.label, group.tokens, group.requestCount])).toEqual([
      ["Read", 200, 1],
      ["Bash", 100, 1],
      [null, 100, 1],
    ]);
    const total = groups.reduce((sum, group) => sum + (group.costUsd ?? 0), 0);
    expect(total).toBeCloseTo(trace.costUsd ?? 0, 12);
  });
});
