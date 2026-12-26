import type { ProviderContextUsageCategory } from "@t3tools/contracts/provider";
import { describe, expect, it } from "vite-plus/test";

import { allocateContextCells, sortContextCategories } from "./ContextUsageGrid.logic";

const category = (
  id: string,
  kind: ProviderContextUsageCategory["kind"],
  tokens: number,
): ProviderContextUsageCategory => ({ id, name: id, kind, tokens, items: [] });

describe("allocateContextCells", () => {
  it("fills used rows first, then free space, with the compaction reserve last", () => {
    const cells = allocateContextCells(
      [
        category("system_tools", "used", 10),
        category("messages", "used", 30),
        category("free_space", "free", 40),
        category("autocompact_buffer", "buffer", 20),
      ],
      100,
      10,
    );
    expect(cells).toEqual([
      "system_tools",
      "messages",
      "messages",
      "messages",
      null,
      null,
      null,
      null,
      "autocompact_buffer",
      "autocompact_buffer",
    ]);
  });

  it("keeps a cell for a small row instead of rounding it away", () => {
    const cells = allocateContextCells(
      [category("memory_files", "used", 1), category("messages", "used", 49)],
      100,
      10,
    );
    expect(cells.filter((cell) => cell === "memory_files")).toHaveLength(1);
    expect(cells.filter((cell) => cell === "messages")).toHaveLength(4);
  });

  it("never overflows the grid when usage exceeds the window", () => {
    const cells = allocateContextCells(
      [category("messages", "used", 180), category("autocompact_buffer", "buffer", 30)],
      100,
      10,
    );
    expect(cells).toHaveLength(10);
    expect(cells.filter((cell) => cell === "autocompact_buffer")).toHaveLength(3);
    expect(cells.filter((cell) => cell === "messages")).toHaveLength(7);
  });
});

describe("sortContextCategories", () => {
  it("orders used rows and their items by tokens, keeping free space and reserve last", () => {
    const sorted = sortContextCategories([
      category("system_prompt", "used", 4),
      {
        ...category("skills", "used", 7),
        items: [
          { label: "a", tokens: 1 },
          { label: "b", tokens: 6 },
        ],
      },
      category("messages", "used", 49),
      category("autocompact_buffer", "buffer", 33),
      category("free_space", "free", 46),
    ]);
    expect(sorted.map((row) => row.id)).toEqual([
      "messages",
      "skills",
      "system_prompt",
      "autocompact_buffer",
      "free_space",
    ]);
    expect(sorted[1]?.items.map((item) => item.label)).toEqual(["b", "a"]);
  });
});
