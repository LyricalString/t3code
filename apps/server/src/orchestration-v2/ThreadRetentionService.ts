import { CommandId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings as ServerSettingsValue } from "@t3tools/contracts/settings";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as SqlClient from "effect/sql/SqlClient";

import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Each family can cascade to hundreds of threads, so a first run is spread over several sweeps. */
const MAX_FAMILIES_PER_SWEEP = 25;

export interface RetentionThread {
  readonly threadId: string;
  readonly projectId: string;
  readonly parentThreadId: string | null;
  /** The thread that started the family; side chats, forks and subagents all share it. */
  readonly rootThreadId: string;
  readonly updatedAtMs: number;
  /** Pinned, snoozed, working, or the target of a scheduled task. */
  readonly held: boolean;
}

function retentionConfigured(settings: ServerSettingsValue): boolean {
  return (
    settings.deleteIdleThreadsAfterDays !== null ||
    Object.values(settings.projectSettingsOverrides).some(
      (entry) => entry.deleteIdleThreadsAfterDays != null,
    )
  );
}

/**
 * Families to delete, the longest idle first. A family goes whole or stays whole: one recent, held
 * or retention-free thread keeps all of it. Threads come parents first.
 */
export function expiredFamilies(
  threads: ReadonlyArray<RetentionThread>,
  settings: ServerSettingsValue,
  nowMs: number,
): ReadonlyArray<ReadonlyArray<RetentionThread>> {
  const families = new Map<string, Array<RetentionThread>>();
  for (const thread of threads) {
    const family = families.get(thread.rootThreadId);
    if (family === undefined) families.set(thread.rootThreadId, [thread]);
    else family.push(thread);
  }
  const expired: Array<{ lastMs: number; family: ReadonlyArray<RetentionThread> }> = [];
  for (const family of families.values()) {
    const keep = family.some((thread) => {
      const days = resolveProjectSettings(settings, ProjectId.make(thread.projectId)).settings
        .deleteIdleThreadsAfterDays;
      // An unreadable date fails the comparison, so it keeps the family.
      return thread.held || days === null || !(thread.updatedAtMs <= nowMs - days * DAY_MS);
    });
    if (keep) continue;
    const ids = new Set(family.map((thread) => thread.threadId));
    const isTop = (thread: RetentionThread) =>
      thread.parentThreadId === null || !ids.has(thread.parentThreadId);
    expired.push({
      lastMs: Math.max(...family.map((thread) => thread.updatedAtMs)),
      family: [...family.filter(isTop), ...family.filter((thread) => !isTop(thread))],
    });
  }
  return expired.sort((left, right) => left.lastMs - right.lastMs).map((entry) => entry.family);
}

/**
 * Deletes conversations idle for longer than `deleteIdleThreadsAfterDays`, through the same command
 * as the thread menu, so messages, tool output and attachments go too. Off unless configured.
 */
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;

  const readThreads = Effect.fn("ThreadRetentionService.readThreads")(function* (
    nowIso: string,
    rootThreadId?: string,
  ) {
    const root = sql`CASE WHEN json_valid(t.payload_json)
      THEN json_extract(t.payload_json, '$.lineage.rootThreadId') END`;
    const rows = yield* sql<{
      readonly thread_id: string;
      readonly project_id: string;
      readonly updated_at: string;
      readonly parent_id: string | null;
      readonly root_id: string | null;
      readonly held: number;
    }>`
      SELECT t.thread_id, t.project_id, t.updated_at, ${root} AS root_id,
        CASE WHEN json_valid(t.payload_json)
          THEN json_extract(t.payload_json, '$.lineage.parentThreadId') END AS parent_id,
        (
          NOT json_valid(t.payload_json)
          OR CASE WHEN json_valid(t.payload_json) THEN
            json_extract(t.payload_json, '$.pinnedAt') IS NOT NULL
            OR COALESCE(json_extract(t.payload_json, '$.snoozedUntil') > ${nowIso}, 0)
          ELSE 1 END
          OR EXISTS (
            SELECT 1 FROM orchestration_v2_projection_runs run
            WHERE run.thread_id = t.thread_id
              AND run.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
          )
          OR EXISTS (SELECT 1 FROM scheduled_tasks task WHERE task.thread_id = t.thread_id)
        ) AS held
      FROM orchestration_v2_projection_threads t
      WHERE t.deleted_at IS NULL
        ${rootThreadId === undefined ? sql`` : sql`AND (${root} = ${rootThreadId} OR t.thread_id = ${rootThreadId})`}
    `;
    return rows.map((row): RetentionThread => ({
      threadId: row.thread_id,
      projectId: row.project_id,
      parentThreadId: row.parent_id,
      rootThreadId: row.root_id ?? row.thread_id,
      updatedAtMs: Date.parse(row.updated_at),
      held: row.held !== 0,
    }));
  });

  const deleteFamily = Effect.fn("ThreadRetentionService.deleteFamily")(function* (
    rootThreadId: string,
  ) {
    const attempted = new Set<string>();
    // Reread before each delete: the user may have come back, and a delete cascades to children.
    while (true) {
      const now = yield* DateTime.now;
      const [family] = expiredFamilies(
        yield* readThreads(DateTime.formatIso(now), rootThreadId),
        yield* settingsService.getSettings,
        DateTime.toEpochMillis(now),
      );
      const next = family?.find((thread) => !attempted.has(thread.threadId));
      if (next === undefined) return;
      attempted.add(next.threadId);
      yield* orchestrator.dispatch({
        type: "thread.delete",
        commandId: CommandId.make(
          `server:retention:${next.threadId}:${DateTime.toEpochMillis(now)}`,
        ),
        threadId: ThreadId.make(next.threadId),
      });
    }
  });

  const sweep = Effect.fn("ThreadRetentionService.sweep")(function* () {
    const settings = yield* settingsService.getSettings;
    if (!retentionConfigured(settings)) return;
    const now = yield* DateTime.now;
    const families = expiredFamilies(
      yield* readThreads(DateTime.formatIso(now)),
      settings,
      DateTime.toEpochMillis(now),
    ).slice(0, MAX_FAMILIES_PER_SWEEP);
    for (const [first] of families) {
      if (first === undefined) continue;
      yield* deleteFamily(first.rootThreadId).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("thread retention skipped a conversation", {
            threadId: first.rootThreadId,
            cause,
          }),
        ),
      );
    }
    if (families.length > 0) {
      yield* Effect.logInfo("thread retention finished a sweep", {
        conversations: families.length,
      });
    }
  });

  const start = Effect.fn("ThreadRetentionService.start")(function* () {
    yield* forkParked(
      sweep().pipe(
        Effect.catch((cause) => Effect.logWarning("thread retention sweep failed", { cause })),
        // Leaves start-up to recovery, and time to undo a setting changed by mistake.
        Effect.delay("15 minutes"),
        Effect.repeat(Schedule.spaced("15 minutes")),
        Effect.asVoid,
      ),
    );
  });

  return { start, sweep };
});
