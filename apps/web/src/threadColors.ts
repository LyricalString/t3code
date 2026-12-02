/**
 * Fork customization #2: a color label on a conversation row. The hues are fixed here and nothing
 * interprets them; they live in uiStateStore's localStorage blob, so no other device sees them.
 */
const THREAD_COLOR_IDS = ["red", "orange", "blue", "violet", "green"] as const;

export type ThreadColorId = (typeof THREAD_COLOR_IDS)[number];

/**
 * On ::before so the row keeps its own background — hover, selected, active and the draft tint still
 * win as upstream wrote them. 3 px wide, inset 6 px, inside the row's own radius.
 */
const THREAD_COLOR_BAR_CLASS =
  "before:absolute before:inset-y-1.5 before:left-[3px] before:w-[3px] before:rounded-[2px] before:content-['']";

const THREAD_COLOR_BAR_BG_CLASS: Record<ThreadColorId, string> = {
  red: "before:bg-red-500",
  orange: "before:bg-orange-500",
  blue: "before:bg-blue-500",
  violet: "before:bg-violet-500",
  green: "before:bg-emerald-500",
};

export function threadColorBarClassName(color: ThreadColorId | null): string | null {
  if (color === null) {
    return null;
  }
  return `${THREAD_COLOR_BAR_CLASS} ${THREAD_COLOR_BAR_BG_CLASS[color]}`;
}

export function isThreadColorId(value: unknown): value is ThreadColorId {
  return typeof value === "string" && (THREAD_COLOR_IDS as readonly string[]).includes(value);
}

/** Menu id to color: `color:red` is a hue, `color:none` clears it, anything else is not ours. */
export function threadColorFromMenuId(action: string): ThreadColorId | null | undefined {
  if (!action.startsWith("color:")) {
    return undefined;
  }
  const id = action.slice("color:".length);
  if (id === "none") {
    return null;
  }
  return isThreadColorId(id) ? id : undefined;
}
