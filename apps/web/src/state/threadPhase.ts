import { CommandId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { DEFAULT_THREAD_PHASE_CATALOG, type ThreadPhaseEntry } from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";

import { PHASE_TAG_PREFIX } from "../threadPhases";
import { randomUUID } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { orchestrationEnvironment } from "./orchestration";
import { serverEnvironment } from "./server";

/** This environment's phase catalog; the fixed default until its settings have loaded. */
export function readThreadPhaseCatalog(
  environmentId: EnvironmentId,
): ReadonlyArray<ThreadPhaseEntry> {
  return (
    appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))?.threadPhaseCatalog ??
    DEFAULT_THREAD_PHASE_CATALOG
  );
}

export type DispatchTagSet = (
  threadRef: ScopedThreadRef,
  tag: string,
  tagged: boolean,
) => Promise<AtomCommandResult<{ readonly sequence: number }, unknown>>;

/**
 * Sets the thread's phase tag to `toId`, or clears its phase for null. A swap clears the old tag
 * first and fails there; its reported outcome is always the SET dispatch's own result.
 */
export async function setThreadPhase(
  threadRef: ScopedThreadRef,
  fromId: string | null,
  toId: string | null,
  dispatch: DispatchTagSet = dispatchTagSet,
): Promise<AtomCommandResult<{ readonly sequence: number }, unknown>> {
  if (fromId === toId) {
    return AsyncResult.success({ sequence: 0 });
  }
  if (toId === null) {
    return dispatch(threadRef, `${PHASE_TAG_PREFIX}${fromId}`, false);
  }
  if (fromId !== null) {
    const cleared = await dispatch(threadRef, `${PHASE_TAG_PREFIX}${fromId}`, false);
    if (cleared._tag === "Failure") {
      return cleared;
    }
  }
  return dispatch(threadRef, `${PHASE_TAG_PREFIX}${toId}`, true);
}

async function dispatchTagSet(
  threadRef: ScopedThreadRef,
  tag: string,
  tagged: boolean,
): Promise<AtomCommandResult<{ readonly sequence: number }, unknown>> {
  return runAtomCommand(
    appAtomRegistry,
    orchestrationEnvironment.v2.dispatchCommand,
    {
      environmentId: threadRef.environmentId,
      input: {
        type: "thread.tag.set",
        commandId: CommandId.make(randomUUID()),
        threadId: threadRef.threadId,
        tag,
        tagged,
      },
    },
    { reportFailure: false },
  );
}
