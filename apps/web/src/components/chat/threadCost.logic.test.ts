import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { deriveThreadCostBreakdown, threadCostKey } from "./threadCost.logic";
import type { ThreadTrace, TraceAgent } from "./threadTrace.logic";

const ENVIRONMENT = EnvironmentId.make("environment-1");

function trace(overrides: Partial<ThreadTrace> = {}): ThreadTrace {
  return {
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
    ...overrides,
  };
}

function agent(overrides: Partial<TraceAgent> = {}): TraceAgent {
  return {
    id: "agent-1",
    rowId: null,
    label: "Agent",
    task: null,
    model: null,
    status: "completed",
    live: false,
    thread: null,
    activeMs: null,
    tokens: null,
    costUsd: null,
    delegated: true,
    sinks: [],
    stepCount: 0,
    ...overrides,
  };
}

function required<T>(value: T | null): T {
  if (value === null) throw new Error("expected a cost breakdown");
  return value;
}

describe("thread cost breakdown", () => {
  it("sums rounded rows so the parts add up to the total", () => {
    const breakdown = required(
      deriveThreadCostBreakdown({
        environmentId: ENVIRONMENT,
        trace: trace({
          tokens: 500_000,
          costUsd: 0.00655,
          unpricedTokens: 10,
          agents: [
            agent({
              id: "child-1",
              thread: { environmentId: null, threadId: "child" },
              costUsd: 0.00524,
              tokens: 250_000,
            }),
            agent({ id: "native", thread: null, costUsd: null }),
          ],
        }),
        childTraces: new Map([["child", trace({ unpricedTokens: 5 })]]),
      }),
    );

    expect(breakdown.ownCost).toBe(0.0066);
    expect(breakdown.childrenCost).toBe(0.0052);
    expect(breakdown.totalCost).toBe(0.0118);
    expect(breakdown.childrenTokens).toBe(250_000);
    expect(breakdown.childrenCount).toBe(1);
    // Child traces live in their own environment's usage, so their unpriced tokens join the note.
    expect(breakdown.unpricedTokens).toBe(15);
    expect(breakdown.costByThread.get(threadCostKey(ENVIRONMENT, "child"))).toBe(0.0052);
  });

  it("counts a reused child thread once", () => {
    const breakdown = required(
      deriveThreadCostBreakdown({
        environmentId: ENVIRONMENT,
        trace: trace({
          costUsd: 0,
          agents: [
            agent({
              id: "follow-up-1",
              thread: { environmentId: null, threadId: "shared" },
              costUsd: 0.02,
            }),
            agent({
              id: "follow-up-2",
              thread: { environmentId: null, threadId: "shared" },
              costUsd: 0.02,
            }),
          ],
        }),
        childTraces: new Map(),
      }),
    );

    expect(breakdown.childrenCount).toBe(1);
    expect(breakdown.childrenCost).toBe(0.02);
    expect(breakdown.totalCost).toBe(0.02);
    expect(breakdown.costByThread.size).toBe(1);
  });

  it("keys remote children by their own environment", () => {
    const breakdown = required(
      deriveThreadCostBreakdown({
        environmentId: ENVIRONMENT,
        trace: trace({
          agents: [
            agent({
              id: "remote",
              thread: { environmentId: "environment-2", threadId: "remote-child" },
              costUsd: 0.01,
            }),
          ],
        }),
        childTraces: new Map(),
      }),
    );

    expect(breakdown.costByThread.has(threadCostKey("environment-2", "remote-child"))).toBe(true);
    expect(breakdown.costByThread.has(threadCostKey(ENVIRONMENT, "remote-child"))).toBe(false);
  });

  it("stays hidden for a thread with nothing spent yet", () => {
    const breakdown = required(
      deriveThreadCostBreakdown({
        environmentId: ENVIRONMENT,
        trace: trace({ tokens: 0 }),
        childTraces: new Map(),
      }),
    );

    expect(breakdown.spent).toBe(false);
    expect(breakdown.totalCost).toBeNull();
  });
});
