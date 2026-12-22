/**
 * Fork customization #3: the color bar on a conversation row, now painted from the server's
 * phase catalog entry rather than customization #2's per-machine hues.
 */
import type { ThreadPhaseColor } from "@t3tools/contracts/settings";

/**
 * On ::before so the row keeps its own background — hover, selected, active and the draft tint still
 * win as upstream wrote them. 3 px wide, inset 6 px, inside the row's own radius.
 */
const THREAD_COLOR_BAR_CLASS =
  "before:absolute before:inset-y-1.5 before:left-[3px] before:w-[3px] before:rounded-[2px] before:content-['']";

const THREAD_COLOR_BAR_BG_CLASS: Record<ThreadPhaseColor, string> = {
  red: "before:bg-red-500",
  orange: "before:bg-orange-500",
  blue: "before:bg-blue-500",
  violet: "before:bg-violet-500",
  green: "before:bg-emerald-500",
};

export function threadColorBarClassName(color: ThreadPhaseColor | null): string | null {
  if (color === null) {
    return null;
  }
  return `${THREAD_COLOR_BAR_CLASS} ${THREAD_COLOR_BAR_BG_CLASS[color]}`;
}
