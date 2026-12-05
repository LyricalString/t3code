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
  commandHead,
  distinctLabels,
  deriveThreadTrace,
  stepSpan,
  traceSinks,
  turnActivity,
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
    tokens: null,
    costUsd: null,
    usage: null,
    costParts: null,
    timeParts: null,
    input: null,
    output: null,
    ...input,
  };
}

const TURN = row({ id: "turn", depth: 0, kind: "turn", startedAtMs: 1_000, endedAtMs: 2_000 });

describe("stepSpan", () => {
  it("places a step in its turn's window, clamped to it", () => {
    expect(stepSpan(row({ id: "a", startedAtMs: 1_250, endedAtMs: 1_500 }), TURN)).toEqual({
      start: 0.25,
      size: 0.25,
    });
    expect(
      stepSpan(row({ id: "b", startedAtMs: 1_900, endedAtMs: 3_000 }), TURN)?.size,
    ).toBeCloseTo(0.1, 10);
    expect(stepSpan(row({ id: "c" }), TURN)).toBeNull();
  });
});

describe("turnActivity", () => {
  it("merges touching steps of one kind and keeps failures apart", () => {
    const segments = turnActivity(TURN, [
      row({ id: "a", startedAtMs: 1_000, endedAtMs: 1_100 }),
      row({ id: "b", startedAtMs: 1_100, endedAtMs: 1_200 }),
      row({ id: "c", startedAtMs: 1_200, endedAtMs: 1_300, status: "failed" }),
      row({ id: "d", category: "edit", startedAtMs: 1_500, endedAtMs: 1_600 }),
      row({ id: "nested", depth: 2, startedAtMs: 1_700, endedAtMs: 1_800 }),
    ]);

    expect(segments.map((segment) => [segment.category, segment.failed])).toEqual([
      ["command", false],
      ["command", true],
      ["edit", false],
    ]);
    expect(segments[0]?.size).toBeCloseTo(0.2, 10);
  });
});

describe("idle time", () => {
  it("counts long gaps with nothing running as idle, not model time", () => {
    const hour = 60 * 60_000;
    const turn = row({ id: "turn", depth: 0, kind: "turn", startedAtMs: 0, endedAtMs: 2 * hour });
    const segments = turnActivity(turn, [
      row({ id: "a", startedAtMs: 60_000, endedAtMs: 120_000 }),
      row({ id: "b", startedAtMs: hour + 120_000, endedAtMs: hour + 180_000 }),
    ]);

    expect(segments.map((segment) => segment.category)).toEqual([
      "command",
      "idle",
      "command",
      "idle",
    ]);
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
