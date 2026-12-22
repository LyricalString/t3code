import { DEFAULT_THREAD_PHASE_CATALOG } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import type { ContextMenuItem } from "@t3tools/contracts/ipc";

import {
  buildSidebarThreadMenuItems,
  buildThreadActionMenuItems,
  threadActionRequiresOperate,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  isPinned: false,
  threadPhaseId: null,
  phaseCatalog: DEFAULT_THREAD_PHASE_CATALOG,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  hasCompletedRun: true,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

describe("buildThreadActionMenuItems", () => {
  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isPinned: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "unpin",
            "phase",
            "unsettle",
            "unsnooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ]
        : [
            "pin",
            "phase",
            "settle",
            "snooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      for (const id of ["snooze", "phase"]) {
        expect(
          items.find((item) => item.id === id)?.children?.every((child) => child.disabled) ?? true,
        ).toBe(true);
      }
    },
  );

  it("disables archive, moving and turning into a project while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canTurnIntoProject: true,
      canContinueElsewhere: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "turn-into-project")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "continue-elsewhere")?.disabled).toBe(true);
  });

  it("marks exactly one Phase submenu entry, matching the thread's phase tag", () => {
    const checkedOf = (threadPhaseId: string | null) =>
      (
        buildThreadActionMenuItems({ ...baseState, threadPhaseId }).find(
          (item) => item.id === "phase",
        )?.children ?? []
      )
        .filter((child) => child.checked)
        .map((child) => child.id);

    expect(checkedOf(null)).toEqual(["phase-clear"]);
    expect(checkedOf("blocked")).toEqual(["phase:blocked"]);
    expect(checkedOf("retired-id")).toEqual([]);
  });

  it("builds the Phase submenu from the catalog, in catalog order", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      phaseCatalog: [
        { id: "review", label: "In review", color: "red", icon: "flame" },
        { id: "done", label: "Done", color: "green", icon: "circle-check" },
      ],
    });
    const children = items.find((item) => item.id === "phase")?.children ?? [];
    expect(children.map((child) => child.id)).toEqual([
      "phase:review",
      "phase:done",
      "phase-clear",
    ]);
    expect(children[0]).toMatchObject({ label: "In review", icon: "flame" });
    expect(items.find((item) => item.id === "phase")).toMatchObject({ separatorBefore: true });
  });

  it("asks the operate scope for every phase action", () => {
    expect(threadActionRequiresOperate("phase")).toBe(true);
    expect(threadActionRequiresOperate("phase:urgent")).toBe(true);
    expect(threadActionRequiresOperate("phase-clear")).toBe(true);
    expect(threadActionRequiresOperate("pin")).toBe(true);
  });
});

describe("buildSidebarThreadMenuItems", () => {
  it("keeps guest sharing, copying and triage open to read-only clients", () => {
    const items = buildSidebarThreadMenuItems({
      ...baseState,
      canOperate: false,
      canTriage: true,
      grouped: false,
      branch: "main",
      canShareWithGuest: true,
      canContinueElsewhere: true,
      canMoveWorkspace: true,
      confirmsDelete: true,
    });
    const disabled = (list: ReadonlyArray<ContextMenuItem>): string[] =>
      list.flatMap((item) => [
        ...(item.disabled ? [item.id] : []),
        ...disabled(item.children ?? []),
      ]);
    expect(disabled(items)).toEqual([
      "pin",
      "phase",
      ...DEFAULT_THREAD_PHASE_CATALOG.map((entry) => `phase:${entry.id}`),
      "phase-clear",
      "rename",
      "regenerate-title",
      "organize",
      "group",
      "move-workspace",
      "continue-elsewhere",
      "archive",
      "delete",
    ]);
  });
});
