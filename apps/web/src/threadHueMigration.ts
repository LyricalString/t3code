import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { readThreadPhaseId } from "./threadPhases";
import { PERSISTED_STATE_KEY } from "./uiStateStore";
import { setThreadPhase } from "./state/threadPhase";
import { environmentThreadShells } from "./state/threads";

/**
 * #3 migration: hands #2's stored hue labels to each thread's server as the matching `phase:<id>`
 * tag, dropping a local entry only once its own dispatch reported Success. Unlanded entries stay
 * for the next connect: thread shells arrive only from settled live snapshots, so acting on them
 * is acting on a connected server.
 */

/** #2's hues and the default-catalog entries they map to. Fixed: it reads historical blobs. */
const LEGACY_HUE_TO_PHASE_ID: Readonly<Record<string, string>> = {
  red: "urgent",
  orange: "blocked",
  blue: "implementing",
  violet: "planning",
  green: "designing",
};

/**
 * Hues wait here, not in the ui-state blob: the store's debounced persistence rewrites that whole
 * blob from its own state, and its thread-color field is retired, so an unlanded label parked
 * there would vanish on any unrelated UI change.
 */
const PENDING_KEY = "t3code:thread-hue-pending:v1";

type PendingHues = Record<string, string>;

function readPendingHues(): PendingHues {
  if (typeof window === "undefined") {
    return {};
  }
  try {
    const raw = window.localStorage.getItem(PENDING_KEY);
    if (!raw) {
      return {};
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(
        (entry): entry is [string, string] => entry[0].length > 0 && typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

function dropPendingHue(threadKey: string): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    const pending = readPendingHues();
    if (!(threadKey in pending)) {
      return;
    }
    delete pending[threadKey];
    if (Object.keys(pending).length === 0) {
      window.localStorage.removeItem(PENDING_KEY);
      return;
    }
    window.localStorage.setItem(PENDING_KEY, JSON.stringify(pending));
  } catch {}
}

/** Moves the retired blob field out before the store can rewrite the blob without it. */
function adoptPersistedThreadHues(): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    if (window.localStorage.getItem(PENDING_KEY) !== null) {
      return;
    }
    const raw = window.localStorage.getItem(PERSISTED_STATE_KEY);
    if (!raw) {
      return;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return;
    }
    const blob = parsed as Record<string, unknown>;
    const stored = blob.threadColorById;
    delete blob.threadColorById;
    if (stored && typeof stored === "object" && !Array.isArray(stored)) {
      // Values the old sanitizer would also have dropped can never become a phase.
      const hues = Object.fromEntries(
        Object.entries(stored as Record<string, unknown>).filter(
          (entry): entry is [string, string] =>
            entry[0].length > 0 &&
            typeof entry[1] === "string" &&
            LEGACY_HUE_TO_PHASE_ID[entry[1]] !== undefined,
        ),
      );
      if (Object.keys(hues).length > 0) {
        window.localStorage.setItem(PENDING_KEY, JSON.stringify(hues));
      }
    }
    window.localStorage.setItem(PERSISTED_STATE_KEY, JSON.stringify(blob));
  } catch {}
}

export function startThreadHuePhaseMigration(
  registry: AtomRegistry.AtomRegistry,
  threadShellsAtom: Atom.Atom<
    ReadonlyArray<EnvironmentThreadShell>
  > = environmentThreadShells.threadShellsAtom,
  setPhase: typeof setThreadPhase = setThreadPhase,
): () => void {
  adoptPersistedThreadHues();
  const inFlight = new Set<string>();
  const migrate = (threads: ReadonlyArray<EnvironmentThreadShell>) => {
    const pending = readPendingHues();
    if (Object.keys(pending).length === 0) {
      return;
    }
    for (const thread of threads) {
      const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
      const hue = pending[threadKey];
      if (hue === undefined || inFlight.has(threadKey)) {
        continue;
      }
      const phaseId = LEGACY_HUE_TO_PHASE_ID[hue];
      // A server-side phase already covers the label; an unmappable value never was one.
      if (readThreadPhaseId(thread.source.tags) !== null || phaseId === undefined) {
        dropPendingHue(threadKey);
        continue;
      }
      inFlight.add(threadKey);
      void setPhase(scopeThreadRef(thread.environmentId, thread.id), null, phaseId)
        .then((result) => {
          if (result._tag === "Success") {
            dropPendingHue(threadKey);
          }
        })
        .catch(() => {})
        .finally(() => {
          inFlight.delete(threadKey);
        });
    }
  };
  return registry.subscribe(threadShellsAtom, migrate, {
    immediate: true,
  });
}
