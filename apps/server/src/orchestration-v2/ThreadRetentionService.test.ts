import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { makeMcpTestBaseLayer } from "../../testkit/McpToolkitSupport.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadRetentionService from "./ThreadRetentionService.ts";

const now = DateTime.makeUnsafe("2026-12-31T12:00:00Z");
const old = DateTime.subtract(now, { days: 31 });
const recent = DateTime.subtract(now, { days: 29 });
const kept = ProjectId.make("project:no-retention");
const cleaned = ProjectId.make("project:retention");
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "test-model" };

const createThread = Effect.fn(function* (
  name: string,
  overrides: Partial<OrchestrationV2AppThread> = {},
  parent?: { readonly id: ThreadId; readonly relation: "subagent" | "fork" },
) {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const threadId = ThreadId.make(`thread:${name}`);
  const updatedAt = overrides.updatedAt ?? old;
  yield* store.apply({
    id: EventId.make(`event:${threadId}`),
    type: "thread.created",
    threadId,
    occurredAt: updatedAt,
    payload: {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId: cleaned,
      title: name,
      providerInstanceId: instanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: null,
      lineage: {
        parentThreadId: parent?.id ?? null,
        relationshipToParent: parent?.relation ?? null,
        rootThreadId: parent?.id ?? threadId,
      },
      forkedFrom: null,
      createdAt: old,
      updatedAt,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
      ...overrides,
    },
  });
  return threadId;
});

const remaining = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly thread_id: string }>`
    SELECT thread_id FROM orchestration_v2_projection_threads
    WHERE deleted_at IS NULL ORDER BY thread_id
  `;
  return rows.map((row) => row.thread_id);
});

/** The clock moves before the server starts, or its timers would replay every year since 1970. */
const provideServer =
  (options: Parameters<typeof makeMcpTestBaseLayer>[0]) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    TestClock.setTime(DateTime.toEpochMillis(now)).pipe(
      Effect.andThen(
        effect.pipe(
          Effect.provide(makeMcpTestBaseLayer({ prefix: "t3-thread-retention-", ...options })),
        ),
      ),
    );

it.effect("deletes only whole idle families of the project that asks for it", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const store = yield* ProjectionStore.ProjectionStoreV2;

    const idle = yield* createThread("idle");
    yield* createThread("idle-subagent", {}, { id: idle, relation: "subagent" });
    yield* createThread("idle-fork", {}, { id: idle, relation: "fork" });
    yield* createThread("idle-archived", { archivedAt: old, settledOverride: "settled" });

    yield* createThread("other-project", { projectId: kept });
    yield* createThread("recent", { updatedAt: recent });
    yield* createThread("pinned", { pinnedAt: old });
    yield* createThread("snoozed", {
      snoozedAt: old,
      snoozedUntil: DateTime.add(now, { days: 1 }),
    });
    const parent = yield* createThread("used-parent");
    yield* createThread("used-child", { updatedAt: recent }, { id: parent, relation: "subagent" });
    const pinnedParent = yield* createThread("pinned-parent", { pinnedAt: old });
    yield* createThread("pinned-child", {}, { id: pinnedParent, relation: "subagent" });
    const crossProject = yield* createThread("cross-parent");
    yield* createThread(
      "cross-child",
      { projectId: kept },
      { id: crossProject, relation: "subagent" },
    );
    const working = yield* createThread("working");
    yield* store.apply({
      id: EventId.make("event:run"),
      type: "run.created",
      threadId: working,
      occurredAt: old,
      payload: {
        id: RunId.make("run:working"),
        threadId: working,
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection,
        providerThreadId: null,
        userMessageId: MessageId.make("message:working"),
        rootNodeId: null,
        activeAttemptId: null,
        status: "waiting",
        requestedAt: old,
        startedAt: old,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      },
    });
    const scheduled = yield* createThread("scheduled");
    yield* sql`
      INSERT INTO scheduled_tasks (
        task_id, title, prompt, enabled, schedule_json, project_id, thread_id,
        workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
        created_by, creation_source, created_at, updated_at, last_run_status, run_count
      ) VALUES (
        'task', 'Task', 'Prompt', 0, '{}', ${cleaned}, ${scheduled}, '{}', '{}', 'full-access',
        'default', 'user', 'web', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'idle', 0
      )
    `;

    const service = yield* ThreadRetentionService.make;
    yield* service.sweep();

    const expected = [
      "thread:cross-child",
      "thread:cross-parent",
      "thread:other-project",
      "thread:pinned",
      "thread:pinned-child",
      "thread:pinned-parent",
      "thread:recent",
      "thread:scheduled",
      "thread:snoozed",
      "thread:used-child",
      "thread:used-parent",
      "thread:working",
    ];
    assert.deepEqual(yield* remaining, expected);
    // The same clean-up the thread menu's Delete queues.
    const purges = yield* sql<{ readonly thread_id: string }>`
      SELECT DISTINCT thread_id FROM orchestration_v2_effect_outbox
      WHERE json_extract(payload_json, '$.type') = 'thread-content.purge' ORDER BY thread_id
    `;
    assert.deepEqual(
      purges.map((row) => row.thread_id),
      ["thread:idle", "thread:idle-archived", "thread:idle-fork", "thread:idle-subagent"],
    );

    yield* service.sweep();
    assert.deepEqual(yield* remaining, expected);
  }).pipe(
    provideServer({
      settings: { projectSettingsOverrides: { [cleaned]: { deleteIdleThreadsAfterDays: 30 } } },
    }),
  ),
);

it.effect("deletes nothing by default", () =>
  Effect.gen(function* () {
    const id = yield* createThread("idle");
    yield* (yield* ThreadRetentionService.make).sweep();
    assert.deepEqual(yield* remaining, [id]);
    // The fixture is one the command can delete, so the setting is what kept it.
    yield* (yield* Orchestrator.OrchestratorV2).dispatch({
      type: "thread.delete",
      commandId: CommandId.make("delete:control"),
      threadId: id,
    });
    assert.deepEqual(yield* remaining, []);
  }).pipe(provideServer({})),
);

it.effect("a project can opt out of the general setting, and a sweep is capped", () =>
  Effect.gen(function* () {
    yield* createThread("opted-out", { projectId: kept });
    for (let index = 0; index < 30; index += 1) yield* createThread(`idle-${index}`);
    const service = yield* ThreadRetentionService.make;
    yield* service.sweep();
    assert.lengthOf(yield* remaining, 6);
    yield* service.sweep();
    assert.deepEqual(yield* remaining, ["thread:opted-out"]);
  }).pipe(
    provideServer({
      settings: {
        deleteIdleThreadsAfterDays: 30,
        projectSettingsOverrides: { [kept]: { deleteIdleThreadsAfterDays: null } },
      },
    }),
  ),
);
