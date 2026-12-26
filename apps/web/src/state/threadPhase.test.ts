import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { setThreadPhase as setThreadPhaseWith, type DispatchTagSet } from "./threadPhase.ts";

// The swap order and the clear-failure short-circuit are what the hue migration leans on.

type Outcome = Awaited<ReturnType<DispatchTagSet>>;

const dispatches: Array<{ tag: string; tagged: boolean }> = [];
let outcomes: Array<Outcome> = [];

const success = (sequence: number): Outcome => AsyncResult.success({ sequence });
const failed = (message: string): Outcome => AsyncResult.failure(Cause.fail(new Error(message)));

const setThreadPhase = (ref: typeof threadRef, fromId: string | null, toId: string | null) =>
  setThreadPhaseWith(ref, fromId, toId, async (_ref, tag, tagged) => {
    dispatches.push({ tag, tagged });
    return outcomes[dispatches.length - 1] ?? success(0);
  });

const threadRef = {
  environmentId: EnvironmentId.make("environment:phase"),
  threadId: ThreadId.make("thread:phase"),
};

beforeEach(() => {
  dispatches.length = 0;
  outcomes = [];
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
    expect(dispatches).toEqual([]);
  });

  it("clears the old tag before setting the new one", async () => {
    outcomes = [success(41), success(42)];
    const result = await setThreadPhase(threadRef, "planning", "implementing");
    expect(dispatches).toEqual([
      { tag: "phase:planning", tagged: false },
      { tag: "phase:implementing", tagged: true },
    ]);
    // The reported outcome is the SET's, not the clear's.
    expect(result).toMatchObject({ _tag: "Success", value: { sequence: 42 } });
  });

  it("short-circuits a swap when the clear fails: the new tag is never set", async () => {
    const failure = failed("no operate scope");
    outcomes = [failure];
    const result = await setThreadPhase(threadRef, "planning", "implementing");
    expect(dispatches).toHaveLength(1);
    expect(dispatches[0]).toMatchObject({ tag: "phase:planning", tagged: false });
    expect(result).toBe(failure);
  });

  it("returns the set's own failure when the clear landed", async () => {
    const failure = failed("disconnected");
    outcomes = [success(41), failure];
    const result = await setThreadPhase(threadRef, "blocked", "urgent");
    expect(dispatches).toEqual([
      { tag: "phase:blocked", tagged: false },
      { tag: "phase:urgent", tagged: true },
    ]);
    expect(result).toBe(failure);
  });

  it("clears with a single untag dispatch when asked to clear", async () => {
    outcomes = [success(43)];
    await expect(setThreadPhase(threadRef, "designing", null)).resolves.toMatchObject({
      _tag: "Success",
      value: { sequence: 43 },
    });
    expect(dispatches).toHaveLength(1);
    expect(dispatches[0]).toMatchObject({ tag: "phase:designing", tagged: false });
  });
});
