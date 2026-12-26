import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { secondTick, toServerClock } from "@t3tools/client-runtime/clock";
import { useMessages } from "gt-react";
import { useSyncExternalStore } from "react";

import { useQuietThreadProjection, useThreadStructures } from "../../state/entities";
import { modelPricesQuery } from "../../state/modelPrices";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import {
  deriveThreadTrace,
  traceModels,
  traceProjectionIsLive,
  type ThreadTrace,
} from "./threadTrace.logic";

const neverSubscribe = () => () => {};
const serverSnapshot = () => 0;

/**
 * The thread's trace, priced once for its own turns and its delegated children.
 * `tick` rebuilds it every second so live durations grow; cost does not need it.
 */
export function useThreadTrace({
  environmentId,
  threadRef,
  workspaceRoot,
  tick = false,
}: {
  readonly environmentId: EnvironmentId;
  /** Null prices nothing and subscribes to nothing. */
  readonly threadRef: ScopedThreadRef | null;
  readonly workspaceRoot: string | undefined;
  readonly tick?: boolean;
}): {
  readonly trace: ThreadTrace | null;
  readonly childTraces: ReadonlyMap<string, ThreadTrace>;
} {
  const resolve = useMessages();
  // Read here so the chat screen can stay on the outline, which tool calls do not replace.
  const projection = useQuietThreadProjection(threadRef)?.projection ?? null;
  // Only delegated children have runs of their own; follow-ups reuse one child thread.
  const childRefs = [
    ...new Map(
      (projection?.subagents ?? []).flatMap((agent) => {
        if (agent.origin !== "app_owned") return [];
        const ref = agent.remoteChild
          ? scopeThreadRef(agent.remoteChild.environmentId, agent.remoteChild.threadId)
          : agent.childThreadId
            ? scopeThreadRef(environmentId, agent.childThreadId)
            : null;
        return ref ? [[`${ref.environmentId}:${ref.threadId}`, ref] as const] : [];
      }),
    ).values(),
  ];
  const childStructures = useThreadStructures(childRefs);
  const live =
    tick &&
    projection !== null &&
    (traceProjectionIsLive(projection) ||
      childStructures.some((child) => child.projection && traceProjectionIsLive(child.projection)));
  const seconds = useSyncExternalStore(
    live ? secondTick.subscribe : neverSubscribe,
    secondTick.getSnapshot,
    serverSnapshot,
  );
  // Without a tick, time is irrelevant here: cost comes from token counts, not clocks.
  const nowMs = live ? toServerClock(environmentId, seconds) : 0;
  const overrides =
    useAtomValue(serverEnvironment.settingsValueAtom(environmentId))?.usagePriceOverrides ?? null;
  const models = traceModels(
    [projection, ...childStructures.map((child) => child.projection)].filter(
      (each) => each !== null,
    ),
  );
  // Servers without this query leave only the user's own prices.
  const published = useEnvironmentQuery(
    models.length === 0 ? null : modelPricesQuery({ environmentId, input: { models } }),
  ).data;
  const prices = published === null && overrides === null ? null : { ...published, ...overrides };
  const childTraces = new Map(
    childStructures.flatMap((child) =>
      child.projection === null || child.projection.runs.length === 0
        ? []
        : [
            [
              child.threadId as string,
              deriveThreadTrace(child.projection, nowMs, resolve, prices, workspaceRoot),
            ] as const,
          ],
    ),
  );
  const trace =
    projection === null
      ? null
      : deriveThreadTrace(projection, nowMs, resolve, prices, workspaceRoot, childTraces);
  return { trace, childTraces };
}
