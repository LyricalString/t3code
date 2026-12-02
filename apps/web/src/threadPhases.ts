/**
 * Fork customization #3: a thread's phase. It lives on the thread as the `phase:<id>` tag, and its
 * label, color and icon come from the server settings catalog, so no copy is translated here.
 */
import type { LucideIcon } from "lucide-react";
import type { ThreadPhaseEntry } from "@t3tools/contracts/settings";

import { lucideIconByName } from "./lib/lucideIconByName";

export const PHASE_TAG_PREFIX = "phase:";

/** Menu ids: `phase:<id>` picks, `phase-clear` clears; the parent item is not an action. */
const PHASE_CLEAR_MENU_ID = "phase-clear";

/** Lucide names the settings editor offers: every one is already imported somewhere in the app. */
export const PHASE_ICON_CHOICES = [
  "palette",
  "compass",
  "code",
  "octagon-alert",
  "flame",
  "bookmark",
  "circle-check",
  "circle-dot",
  "layers",
  "tag",
  "target",
  "wrench",
] as const;

/** The shell's phase tag id, or null when the thread has none. */
export function readThreadPhaseId(tags: ReadonlyArray<string> | undefined): string | null {
  if (tags === undefined) {
    return null;
  }
  for (const tag of tags) {
    if (tag.startsWith(PHASE_TAG_PREFIX) && tag.length > PHASE_TAG_PREFIX.length) {
      return tag.slice(PHASE_TAG_PREFIX.length);
    }
  }
  return null;
}

/** Menu id to phase id: `phase:<id>` is an id, `phase-clear` is null, anything else is not ours. */
export function threadPhaseFromMenuId(action: string): string | null | undefined {
  if (action === PHASE_CLEAR_MENU_ID) {
    return null;
  }
  if (!action.startsWith(PHASE_TAG_PREFIX)) {
    return undefined;
  }
  const id = action.slice(PHASE_TAG_PREFIX.length);
  return id.length > 0 ? id : undefined;
}

export function findThreadPhaseEntry(
  catalog: ReadonlyArray<ThreadPhaseEntry>,
  id: string | null,
): ThreadPhaseEntry | null {
  if (id === null) {
    return null;
  }
  return catalog.find((entry) => entry.id === id) ?? null;
}

/** Icons the catalog saves, plus one fallback when a name no longer resolves. */
export function resolvePhaseIcon(icon: string): LucideIcon {
  return lucideIconByName(icon) ?? lucideIconByName("tag")!;
}
