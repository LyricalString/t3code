import {
  ATALAYA_MAX_REMAINING_MS,
  ATALAYA_SPLIT_STEP,
  type AtalayaCapacity,
  type AtalayaSplit,
} from "@t3tools/contracts/atalaya";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { fileBasename } from "@t3tools/shared/path";

import type { EnvironmentThreadShell } from "./state/models.ts";

const ATALAYA_EXTENSION_HOURS = 2;

/** The end and extra cost of a longer rental; null when Atalaya would refuse it. */
export function atalayaExtension(
  capacity: AtalayaCapacity,
  now: number,
): { readonly endsAt: number; readonly eur: number | null } | null {
  if (capacity.endsAt === null || capacity.state === "off" || capacity.state === "unsupervised")
    return null;
  const endsAt = capacity.endsAt + ATALAYA_EXTENSION_HOURS * 60 * 60_000;
  if (endsAt > now + ATALAYA_MAX_REMAINING_MS) return null;
  return {
    endsAt,
    eur: capacity.eurPerHour === null ? null : capacity.eurPerHour * ATALAYA_EXTENSION_HOURS,
  };
}

/** Every split the rented machines allow, with the current one even when it no longer fits. */
export function atalayaSplitOptions(capacity: AtalayaCapacity): ReadonlyArray<AtalayaSplit> {
  // A split also applies to the machines still being set up.
  const rented = capacity.machines.reduce((sum, machine) => sum + machine.vcpus, 0);
  const steps = Math.floor(Math.max(capacity.totalVcpus, rented) / ATALAYA_SPLIT_STEP);
  const options: AtalayaSplit[] = [
    "auto",
    ...Array.from({ length: steps + 1 }, (_, index) => index * ATALAYA_SPLIT_STEP),
  ];
  return options.includes(capacity.split) ? options : [...options, capacity.split];
}

type JobThread = Pick<
  EnvironmentThreadShell,
  "environmentId" | "worktreePath" | "lineage" | "archivedAt" | "runtime" | "updatedAt"
>;

/**
 * The thread a job most likely belongs to. Atalaya only knows the worktree, which subagents share
 * with their parent, so a listed thread wins, then a running one, then the latest.
 */
export function atalayaJobThread<T extends JobThread>(
  threads: ReadonlyArray<T>,
  environmentId: EnvironmentId,
  worktree: string | null,
): T | null {
  if (worktree === null) return null;
  const rank = (thread: T) =>
    (isListedThreadLineage(thread.lineage) ? 2 : 0) + (thread.runtime?.activeRunId == null ? 0 : 1);
  let best: T | null = null;
  for (const thread of threads) {
    if (
      thread.environmentId !== environmentId ||
      thread.archivedAt !== null ||
      thread.worktreePath === null ||
      fileBasename(thread.worktreePath) !== worktree
    )
      continue;
    const lead = best === null ? 1 : rank(thread) - rank(best);
    if (best === null || lead > 0 || (lead === 0 && thread.updatedAt > best.updatedAt))
      best = thread;
  }
  return best;
}
