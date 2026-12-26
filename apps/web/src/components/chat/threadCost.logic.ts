import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import type { ThreadTrace, TraceAgent } from "./threadTrace.logic";

/** A hundredth of a cent: the precision the card prints, and the unit it sums in. */
export function roundCostUsd(usd: number): number {
  return Math.round(usd * 10_000) / 10_000;
}

/** One key per thread across environments, as rows scope them. */
export function threadCostKey(environmentId: string, threadId: string): string {
  return `${environmentId}:${threadId}`;
}

export interface ThreadCostBreakdown {
  /** False before the thread has spent anything, so the card can stay away. */
  readonly spent: boolean;
  readonly ownCost: number | null;
  readonly ownTokens: number | null;
  readonly childrenCost: number | null;
  readonly childrenTokens: number | null;
  readonly childrenCount: number;
  readonly totalCost: number | null;
  readonly unpricedTokens: number;
  /** Delegated child threads, rounded like the rows, so the row costs add up to the total. */
  readonly costByThread: ReadonlyMap<string, number>;
}

/**
 * Splits a trace's cost into this thread and the threads it delegated.
 * Follow-ups reuse one child thread, so its cost belongs to the thread, not each agent.
 */
export function deriveThreadCostBreakdown({
  environmentId,
  trace,
  childTraces,
}: {
  readonly environmentId: EnvironmentId;
  readonly trace: ThreadTrace | null;
  readonly childTraces: ReadonlyMap<string, ThreadTrace>;
}): ThreadCostBreakdown | null {
  if (trace === null) return null;

  const delegated = new Map<string, TraceAgent>();
  for (const agent of trace.agents) {
    if (!agent.delegated || agent.thread === null) continue;
    const key = threadCostKey(agent.thread.environmentId ?? environmentId, agent.thread.threadId);
    if (!delegated.has(key)) delegated.set(key, agent);
  }
  const agents = [...delegated.values()];

  // Each row is rounded once and the rows are summed, so the parts always add up to the total.
  const ownCost = trace.costUsd === null ? null : roundCostUsd(trace.costUsd);
  const costByThread = new Map<string, number>();
  for (const [key, agent] of delegated) {
    if (agent.costUsd !== null) costByThread.set(key, roundCostUsd(agent.costUsd));
  }
  const childrenCost =
    costByThread.size === 0 ? null : [...costByThread.values()].reduce((a, b) => a + b, 0);
  const childrenTokens = agents.flatMap((agent) => (agent.tokens === null ? [] : [agent.tokens]));
  const childrenUnpriced = [...childTraces.values()].reduce(
    (sum, child) => sum + child.unpricedTokens,
    0,
  );
  return {
    spent: (trace.tokens ?? 0) > 0 || trace.costUsd !== null || trace.agents.length > 0,
    ownCost,
    ownTokens: trace.tokens,
    childrenCost,
    childrenTokens: childrenTokens.length === 0 ? null : childrenTokens.reduce((a, b) => a + b, 0),
    childrenCount: agents.length,
    totalCost:
      ownCost === null && childrenCost === null
        ? null
        : roundCostUsd((ownCost ?? 0) + (childrenCost ?? 0)),
    unpricedTokens: trace.unpricedTokens + childrenUnpriced,
    costByThread,
  };
}
