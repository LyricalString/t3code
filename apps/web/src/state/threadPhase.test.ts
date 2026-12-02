import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

// Diff-refute pass (2026-12-02): the menu test mocks this module wholesale, so the swap order and
// the clear-failure short-circuit — the two claims M3's migration leans on — are pinned here.

const state = vi.hoisted(() => ({
  dispatches: [] as Array<{ tag: string; tagged: boolean; commandId: string }>,
  outcomes: [] as Array<{ _tag: string; value?: unknown; cause?: unknown }>,
  settings: undefined as { threadPhaseCatalog?: unknown } | undefined,
}));

vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  runAtomCommand: (async (_registry: unknown, _atom: unknown, request: { input: unknown }) => {
    const { tag, tagged, commandId } = request.input as {
      tag: string;
      tagged: boolean;
      commandId: string;
    };
    state.dispatches.push({ tag, tagged, commandId });
    return (
      state.outcomes[state.dispatches.length - 1] ?? { _tag: "Success", value: { sequence: 0 } }
    );
  }) as never,
}));
vi.mock(
  import("./orchestration"),
  () => ({ orchestrationEnvironment: { v2: { dispatchCommand: "dispatch-atom" } } }) as never,
);
vi.mock(
  import("./server"),
  () =>
    ({
      serverEnvironment: { settingsValueAtom: (environmentId: unknown) => environmentId },
    }) as never,
);
vi.mock(
  import("../rpc/atomRegistry"),
  () => ({ appAtomRegistry: { get: (_atom: unknown) => state.settings } }) as never,
);

import { DEFAULT_THREAD_PHASE_CATALOG, type ThreadPhaseEntry } from "@t3tools/contracts/settings";
import { readThreadPhaseCatalog, setThreadPhase } from "./threadPhase.ts";

const threadRef = {
  environmentId: EnvironmentId.make("environment:phase"),
  threadId: ThreadId.make("thread:phase"),
};

beforeEach(() => {
  state.dispatches.length = 0;
  state.outcomes.length = 0;
  state.settings = undefined;
});

describe("setThreadPhase", () => {
  it("does nothing when the phase is unchanged, including null to null", async () => {
    await expect(setThreadPhase(threadRef, null, null)).resolves.toMatchObject({
      _tag: "Success",
      value: { sequence: 0 },
    });
    await expect(setThreadPhase(threadRef, "urgent", "urgent")).resolves.toMatchObject({
      _tag: "Success",
    });
    expect(state.dispatches).toEqual([]);
  });

  it("clears the old tag before setting the new one, each with its own command id", async () => {
    state.outcomes = [
      { _tag: "Success", value: { sequence: 41 } },
      { _tag: "Success", value: { sequence: 42 } },
    ];
    const result = await setThreadPhase(threadRef, "planning", "implementing");
    expect(state.dispatches.map(({ tag, tagged }) => ({ tag, tagged }))).toEqual([
      { tag: "phase:planning", tagged: false },
      { tag: "phase:implementing", tagged: true },
    ]);
    expect(state.dispatches[0]!.commandId).toMatch(/.{8,}/);
    expect(state.dispatches[1]!.commandId).toMatch(/.{8,}/);
    expect(state.dispatches[0]!.commandId).not.toBe(state.dispatches[1]!.commandId);
    // The reported outcome is the SET's, not the clear's.
    expect(result).toMatchObject({ _tag: "Success", value: { sequence: 42 } });
  });

  it("short-circuits a swap when the clear fails: the new tag is never set", async () => {
    const failure = { _tag: "Failure", cause: new Error("no operate scope") };
    state.outcomes = [failure];
    const result = await setThreadPhase(threadRef, "planning", "implementing");
    expect(state.dispatches).toHaveLength(1);
    expect(state.dispatches[0]).toMatchObject({ tag: "phase:planning", tagged: false });
    expect(result).toBe(failure);
  });

  it("returns the set's own failure when the clear landed", async () => {
    const failure = { _tag: "Failure", cause: new Error("disconnected") };
    state.outcomes = [{ _tag: "Success", value: { sequence: 41 } }, failure];
    const result = await setThreadPhase(threadRef, "blocked", "urgent");
    expect(state.dispatches.map(({ tag, tagged }) => ({ tag, tagged }))).toEqual([
      { tag: "phase:blocked", tagged: false },
      { tag: "phase:urgent", tagged: true },
    ]);
    expect(result).toBe(failure);
  });

  it("clears with a single untag dispatch when asked to clear", async () => {
    state.outcomes = [{ _tag: "Success", value: { sequence: 43 } }];
    await expect(setThreadPhase(threadRef, "designing", null)).resolves.toMatchObject({
      _tag: "Success",
      value: { sequence: 43 },
    });
    expect(state.dispatches).toHaveLength(1);
    expect(state.dispatches[0]).toMatchObject({ tag: "phase:designing", tagged: false });
  });
});

describe("readThreadPhaseCatalog", () => {
  it("serves the fixed default until this environment's settings have loaded", () => {
    expect(readThreadPhaseCatalog(threadRef.environmentId)).toEqual(DEFAULT_THREAD_PHASE_CATALOG);
  });

  it("serves this environment's catalog once settings arrive", () => {
    const catalog = [
      { id: "reviewing", label: "Reviewing", color: "blue", icon: "eye" },
    ] as ReadonlyArray<ThreadPhaseEntry>;
    state.settings = { threadPhaseCatalog: catalog };
    expect(readThreadPhaseCatalog(threadRef.environmentId)).toEqual(catalog);
  });
});
