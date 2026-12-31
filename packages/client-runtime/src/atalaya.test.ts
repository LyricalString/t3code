import type { AtalayaCapacity } from "@t3tools/contracts/atalaya";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { atalayaExtension, atalayaJobThread, atalayaSplitOptions } from "./atalaya.ts";
import { presentThreadShell } from "./state/models.ts";
import { v2ThreadShell } from "./state/orchestrationV2TestFixtures.ts";

const HOUR = 60 * 60_000;
const NOW = 1_800_000_000_000;
const capacity: AtalayaCapacity = {
  state: "ready",
  workOn: "cloud",
  totalVcpus: 24,
  machines: [],
  ciVcpus: 16,
  split: "auto",
  ciQueue: 0,
  endsAt: NOW + HOUR,
  eurPerHour: 0.25,
  resources: [],
  jobs: [],
  order: null,
};

it("extends two hours past the current end, up to twelve hours from now", () => {
  expect(atalayaExtension(capacity, NOW)).toEqual({ endsAt: NOW + 3 * HOUR, eur: 0.5 });
  expect(atalayaExtension({ ...capacity, endsAt: NOW + 10 * HOUR }, NOW)).not.toBeNull();
  expect(atalayaExtension({ ...capacity, endsAt: NOW + 10 * HOUR + 1 }, NOW)).toBeNull();
  expect(atalayaExtension({ ...capacity, state: "unsupervised" }, NOW)).toBeNull();
});

it("keeps a fixed split selectable after the machines shrink", () => {
  expect(atalayaSplitOptions(capacity)).toEqual(["auto", 0, 8, 16, 24]);
  expect(atalayaSplitOptions({ ...capacity, split: 32 })).toEqual(["auto", 0, 8, 16, 24, 32]);
});

it("offers splits that count the machine being set up", () => {
  const setup = { step: 2, steps: 5, kind: "docker", startedAt: NOW } as const;
  const machines = [
    { vcpus: 16, ciVcpus: 8, ready: true, setup: null },
    { vcpus: 16, ciVcpus: 0, ready: false, setup },
  ];
  expect(atalayaSplitOptions({ ...capacity, totalVcpus: 16, machines })).toEqual([
    "auto",
    0,
    8,
    16,
    24,
    32,
  ]);
});

it("names a job after the listed thread of its worktree, not a running subagent", () => {
  const environmentId = EnvironmentId.make("environment-1");
  const shell = {
    ...v2ThreadShell,
    id: ThreadId.make("parent"),
    worktreePath: "/worktrees/repo/t3-1234",
    activeRunId: null,
  };
  const parent = presentThreadShell(environmentId, shell);
  const subagent = presentThreadShell(environmentId, {
    ...shell,
    id: ThreadId.make("subagent"),
    activeRunId: RunId.make("run-1"),
    status: "running",
    lineage: { ...shell.lineage, parentThreadId: shell.id, relationshipToParent: "subagent" },
  });
  const threads = [subagent, parent];
  expect(atalayaJobThread(threads, environmentId, "t3-1234")).toBe(parent);
  expect(atalayaJobThread(threads, environmentId, "t3-12")).toBeNull();
  expect(atalayaJobThread(threads, EnvironmentId.make("other"), "t3-1234")).toBeNull();
});
