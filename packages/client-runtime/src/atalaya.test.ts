import type { AtalayaCapacity } from "@t3tools/contracts/atalaya";
import { expect, it } from "vite-plus/test";

import { atalayaExtension, atalayaSplitOptions } from "./atalaya.ts";

const HOUR = 60 * 60_000;
const NOW = 1_800_000_000_000;
const capacity: AtalayaCapacity = {
  state: "ready",
  workOn: "cloud",
  totalVcpus: 24,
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
