import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  dispatches: [] as Array<{
    environmentId: string;
    threadId: string;
    tag: string;
    tagged: boolean;
  }>,
  outcomes: [] as Array<{ _tag: string; value?: unknown; cause?: unknown }>,
  settings: undefined as { threadPhaseCatalog?: unknown } | undefined,
  holdNext: false,
  release: undefined as undefined | (() => void),
}));

// The real setThreadPhase rides these, exactly as apps/web/src/state/threadPhase.test.ts pins them.
vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  runAtomCommand: (async (
    _registry: unknown,
    _atom: unknown,
    request: {
      environmentId: string;
      input: { threadId: string; tag: string; tagged: boolean };
    },
  ) => {
    state.dispatches.push({
      environmentId: request.environmentId,
      threadId: request.input.threadId,
      tag: request.input.tag,
      tagged: request.input.tagged,
    });
    const outcome = state.outcomes[state.dispatches.length - 1] ?? {
      _tag: "Success",
      value: { sequence: 0 },
    };
    if (state.holdNext) {
      state.holdNext = false;
      await new Promise<void>((resolve) => {
        state.release = resolve;
      });
    }
    return outcome;
  }) as never,
}));
vi.mock(
  import("./state/orchestration"),
  () => ({ orchestrationEnvironment: { v2: { dispatchCommand: "dispatch-atom" } } }) as never,
);
vi.mock(
  import("./state/server"),
  () =>
    ({
      serverEnvironment: { settingsValueAtom: (environmentId: unknown) => environmentId },
    }) as never,
);
vi.mock(
  import("./rpc/atomRegistry"),
  () => ({ appAtomRegistry: { get: (_atom: unknown) => state.settings } }) as never,
);
vi.mock("./state/threads", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentThreadShells: {
      threadShellsAtom: Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]),
    },
  };
});

import { PERSISTED_STATE_KEY } from "./uiStateStore";
import { environmentThreadShells } from "./state/threads";
import { startThreadHuePhaseMigration } from "./threadHueMigration";

const PENDING_KEY = "t3code:thread-hue-pending:v1";
const environmentId = EnvironmentId.make("environment:hue");
const otherEnvironmentId = EnvironmentId.make("environment:other");

const keyIn = (environment: EnvironmentId, thread: string) =>
  scopedThreadKey(scopeThreadRef(environment, ThreadId.make(thread)));

function makeShell(
  environment: EnvironmentId,
  thread: string,
  tags: ReadonlyArray<string> = [],
): EnvironmentThreadShell {
  return {
    environmentId: environment,
    id: ThreadId.make(thread),
    source: { tags },
  } as unknown as EnvironmentThreadShell;
}

function seedPending(pending: Record<string, string>): void {
  localStorage.setItem(PENDING_KEY, JSON.stringify(pending));
}

function readPending(): Record<string, string> | null {
  const raw = localStorage.getItem(PENDING_KEY);
  return raw === null ? null : (JSON.parse(raw) as Record<string, string>);
}

function createLocalStorageStub(): Storage {
  const store = new Map<string, string>();
  return {
    clear: () => {
      store.clear();
    },
    getItem: (key) => store.get(key) ?? null,
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
    removeItem: (key) => {
      store.delete(key);
    },
    setItem: (key, value) => {
      store.set(key, value);
    },
  };
}

function startMigration() {
  const tasks: Array<() => void> = [];
  const registry = AtomRegistry.make({
    scheduleTask: (task) => {
      tasks.push(task);
      return () => {};
    },
  });
  const shells = environmentThreadShells.threadShellsAtom;
  if (!Atom.isWritable(shells)) throw new Error("Expected writable test shell state");
  const stop = startThreadHuePhaseMigration(registry);
  return {
    stop,
    setShells(next: ReadonlyArray<EnvironmentThreadShell>) {
      registry.set(shells, next);
      for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) task();
    },
    [Symbol.dispose]() {
      stop();
      registry.dispose();
    },
  };
}

const success = { _tag: "Success", value: { sequence: 7 } };
const failure = { _tag: "Failure", cause: new Error("no operate scope") };

beforeEach(() => {
  const stub = createLocalStorageStub();
  vi.stubGlobal("window", { localStorage: stub });
  vi.stubGlobal("localStorage", stub);
  state.dispatches.length = 0;
  state.outcomes.length = 0;
  state.settings = undefined;
  state.holdNext = false;
  state.release = undefined;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("startThreadHuePhaseMigration", () => {
  it.each([
    ["red", "urgent"],
    ["orange", "blocked"],
    ["blue", "implementing"],
    ["violet", "planning"],
    ["green", "designing"],
  ])("hands the legacy hue %s to the server as phase:%s", async (hue, phaseId) => {
    const key = keyIn(environmentId, "thread-hue-1");
    localStorage.setItem(PERSISTED_STATE_KEY, JSON.stringify({ threadColorById: { [key]: hue } }));
    using migration = startMigration();

    migration.setShells([makeShell(environmentId, "thread-hue-1")]);
    await vi.waitFor(() => expect(state.dispatches).toHaveLength(1));
    expect(state.dispatches[0]).toMatchObject({
      environmentId: "environment:hue",
      threadId: "thread-hue-1",
      tag: `phase:${phaseId}`,
      tagged: true,
    });
    await vi.waitFor(() => expect(readPending()).toBeNull());
    expect(localStorage.getItem(PERSISTED_STATE_KEY)).not.toContain("threadColorById");
  });

  it("drops only the entry whose dispatch reported Success and retains the failed one", async () => {
    const landed = keyIn(environmentId, "thread-landed");
    const retained = keyIn(environmentId, "thread-retained");
    seedPending({ [landed]: "red", [retained]: "blue" });
    state.outcomes = [success, failure];
    using migration = startMigration();

    migration.setShells([
      makeShell(environmentId, "thread-landed"),
      makeShell(environmentId, "thread-retained"),
    ]);
    await vi.waitFor(() => expect(readPending()).toEqual({ [retained]: "blue" }));
    expect(state.dispatches).toHaveLength(2);
  });

  it("retries the retained entry on a later connect, once its attempt has settled", async () => {
    const retained = keyIn(environmentId, "thread-retained");
    seedPending({ [retained]: "blue" });
    state.outcomes = [failure];
    // Diff-refute pass (2026-12-02): the first version raced the settlement chain's microtask
    // ticks and held only by tick arithmetic. A held outcome makes the skip a fact about the
    // in-flight guard, provable while the attempt is demonstrably unsettled.
    state.holdNext = true;
    using migration = startMigration();

    migration.setShells([makeShell(environmentId, "thread-retained")]);
    await vi.waitFor(() => expect(state.dispatches).toHaveLength(1));
    expect(readPending()).toEqual({ [retained]: "blue" });

    // A connect while the first attempt is provably unsettled must not re-dispatch it.
    migration.setShells([
      makeShell(environmentId, "thread-retained"),
      makeShell(environmentId, "thread-unrelated"),
    ]);
    expect(state.dispatches).toHaveLength(1);

    // Once it settles as a failure, later connects keep re-pushing the shell until it lands.
    state.release!();
    await vi.waitFor(() => {
      migration.setShells([
        makeShell(environmentId, "thread-retained"),
        makeShell(environmentId, "thread-unrelated"),
      ]);
      expect(state.dispatches).toHaveLength(2);
    });
    await vi.waitFor(() => expect(readPending()).toBeNull());
    expect(state.dispatches[1]).toMatchObject({ tag: "phase:implementing", tagged: true });
  });

  it("is an idempotent no-op with an empty or absent map", () => {
    using migration = startMigration();
    migration.setShells([makeShell(environmentId, "thread-hue-1")]);
    expect(state.dispatches).toEqual([]);
    expect(readPending()).toBeNull();

    seedPending({});
    migration.setShells([makeShell(environmentId, "thread-hue-2")]);
    expect(state.dispatches).toEqual([]);
    expect(readPending()).toEqual({});
  });

  it("moves the stored blob field into pending once and leaves every other field alone", () => {
    const landed = keyIn(environmentId, "thread-hue-1");
    localStorage.setItem(
      PERSISTED_STATE_KEY,
      JSON.stringify({
        threadColorById: { [landed]: "green", "environment:gone:thread-x": "chartreuse" },
        projectOrder: ["physical-a"],
      }),
    );

    using first = startMigration();
    expect(readPending()).toEqual({ [landed]: "green" });
    expect(JSON.parse(localStorage.getItem(PERSISTED_STATE_KEY) ?? "{}")).toEqual({
      projectOrder: ["physical-a"],
    });
    first.stop();

    // A second start never re-reads the (now field-less) blob nor drops the pending entries.
    using _second = startMigration();
    expect(readPending()).toEqual({ [landed]: "green" });
    expect(state.dispatches).toEqual([]);
  });

  it("keeps entries of environments whose shells have not arrived", async () => {
    const foreign = keyIn(otherEnvironmentId, "thread-offline");
    seedPending({ [foreign]: "orange" });
    using migration = startMigration();

    migration.setShells([makeShell(environmentId, "thread-hue-1")]);
    expect(state.dispatches).toEqual([]);
    expect(readPending()).toEqual({ [foreign]: "orange" });
  });

  it("drops the hue without dispatching when the server already carries a phase", async () => {
    const key = keyIn(environmentId, "thread-tagged");
    seedPending({ [key]: "red" });
    using migration = startMigration();

    migration.setShells([makeShell(environmentId, "thread-tagged", ["phase:planning"])]);
    await vi.waitFor(() => expect(readPending()).toBeNull());
    expect(state.dispatches).toEqual([]);
  });

  it("drops a pending value that maps to no phase", async () => {
    const key = keyIn(environmentId, "thread-hue-1");
    seedPending({ [key]: "chartreuse" });
    using migration = startMigration();

    migration.setShells([makeShell(environmentId, "thread-hue-1")]);
    await vi.waitFor(() => expect(readPending()).toBeNull());
    expect(state.dispatches).toEqual([]);
  });
});
