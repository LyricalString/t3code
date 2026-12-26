import type { ProviderContextUsageCategory } from "@t3tools/contracts/provider";

export const CONTEXT_GRID_COLUMNS = 24;
const CONTEXT_GRID_CELLS = CONTEXT_GRID_COLUMNS * 6;

/** Used rows and their items largest first; free space and the compaction reserve stay at the end. */
export function sortContextCategories(
  categories: ReadonlyArray<ProviderContextUsageCategory>,
): ReadonlyArray<ProviderContextUsageCategory> {
  const used = categories.filter((category) => category.kind === "used");
  const rest = categories.filter((category) => category.kind !== "used");
  return [
    ...used
      .map((category) => ({
        ...category,
        items: category.items.toSorted((a, b) => b.tokens - a.tokens),
      }))
      .toSorted((a, b) => b.tokens - a.tokens),
    ...rest,
  ];
}

/** Each cell's category id, or null for free space: used rows first, the compaction reserve last. */
export function allocateContextCells(
  categories: ReadonlyArray<ProviderContextUsageCategory>,
  maxTokens: number,
  cells = CONTEXT_GRID_CELLS,
): ReadonlyArray<string | null> {
  if (maxTokens <= 0) return Array.from({ length: cells }, () => null);
  const share = (tokens: number) => (tokens / maxTokens) * cells;
  const used = categories.filter((category) => category.kind === "used" && category.tokens > 0);
  const reserve = categories.filter(
    (category) => category.kind === "buffer" && category.tokens > 0,
  );
  const reserveCells = Math.min(cells, Math.round(share(sumTokens(reserve))));
  const usedCells = Math.min(cells - reserveCells, Math.round(share(sumTokens(used))));
  const counts = largestRemainder(
    used.map((category) => share(category.tokens)),
    usedCells,
  );
  const reserveCounts = largestRemainder(
    reserve.map((category) => share(category.tokens)),
    reserveCells,
  );
  return [
    ...used.flatMap((category, index) =>
      Array.from({ length: counts[index] ?? 0 }, () => category.id),
    ),
    ...Array.from({ length: cells - usedCells - reserveCells }, () => null),
    ...reserve.flatMap((category, index) =>
      Array.from({ length: reserveCounts[index] ?? 0 }, () => category.id),
    ),
  ];
}

function sumTokens(categories: ReadonlyArray<ProviderContextUsageCategory>) {
  return categories.reduce((total, category) => total + category.tokens, 0);
}

/** Rounds shares to whole cells that add up to `total`; any non-zero share keeps at least one cell when it can. */
function largestRemainder(shares: ReadonlyArray<number>, total: number): number[] {
  if (shares.length === 0 || total <= 0) return shares.map(() => 0);
  const sum = shares.reduce((acc, share) => acc + share, 0);
  const scaled = shares.map((share) => (sum > 0 ? (share / sum) * total : 0));
  const counts = scaled.map((value) => Math.floor(value));
  let left = total - counts.reduce((acc, count) => acc + count, 0);
  const order = scaled
    .map((value, index) => ({ index, rest: value - Math.floor(value), empty: counts[index] === 0 }))
    .toSorted((a, b) => Number(b.empty) - Number(a.empty) || b.rest - a.rest);
  for (const { index } of order) {
    if (left <= 0) break;
    counts[index] = (counts[index] ?? 0) + 1;
    left -= 1;
  }
  return counts;
}
