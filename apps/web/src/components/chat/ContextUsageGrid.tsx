import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  ProviderContextUsageCategory,
  ProviderContextUsageResult,
} from "@t3tools/contracts/provider";
import { ChevronRightIcon } from "lucide-react";
import { msg, useGT, useLocale, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { contextUsageQuery } from "../../state/contextUsage";
import { useEnvironmentQuery } from "../../state/query";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import {
  allocateContextCells,
  CONTEXT_GRID_COLUMNS,
  sortContextCategories,
} from "./ContextUsageGrid.logic";

const CATEGORY_LABEL: Record<string, string> = {
  system_prompt: msg("System prompt"),
  system_tools: msg("System tools"),
  mcp_tools: msg("MCP tools"),
  mcp_instructions: msg("MCP instructions"),
  custom_agents: msg("Custom agents"),
  memory_files: msg("Memory files"),
  skills: msg("Skills"),
  messages: msg("Messages"),
  free_space: msg("Free space"),
  autocompact_buffer: msg("Auto-compact reserve"),
  compact_buffer: msg("Compact reserve"),
};

const CATEGORY_COLOR: Record<string, string> = {
  system_prompt: "bg-violet-500",
  system_tools: "bg-sky-500",
  mcp_tools: "bg-teal-500",
  mcp_instructions: "bg-cyan-400",
  custom_agents: "bg-pink-500",
  memory_files: "bg-lime-500",
  skills: "bg-orange-400",
  messages: "bg-blue-600 dark:bg-blue-400",
};

function categoryColor(category: Pick<ProviderContextUsageCategory, "id" | "kind">) {
  if (category.kind === "free") return "bg-muted-foreground/15";
  if (category.kind === "buffer") return "bg-muted-foreground/40";
  return CATEGORY_COLOR[category.id] ?? "bg-zinc-500";
}

/** The agent's own per-category view of its window, re-read whenever its live token total moves. */
export function useLiveContextUsage({
  environmentId,
  threadId,
  usedTokens,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly usedTokens: number;
}) {
  const query = useEnvironmentQuery(contextUsageQuery({ environmentId, input: { threadId } }));
  const { refresh } = query;
  const readAtTokens = useRef(usedTokens);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-reads the agent's breakdown when its live token total moves
  useEffect(() => {
    if (readAtTokens.current === usedTokens) return;
    readAtTokens.current = usedTokens;
    refresh();
  }, [refresh, usedTokens]);
  const usage = query.data;
  return usage === null || usage.maxTokens <= 0 ? null : usage;
}

/** The provider's per-category breakdown of the context window. */
export function ContextUsageGrid({
  usage,
  open,
  panelId,
  isCompacting,
  onCompact,
}: {
  readonly usage: ProviderContextUsageResult;
  /** Whether the cells and category list show; the compact action stays either way. */
  readonly open: boolean;
  readonly panelId: string;
  readonly isCompacting: boolean;
  readonly onCompact: (() => void) | null;
}) {
  const m = useMessages();
  const gt = useGT();
  const locale = useLocale();
  const formattingLocale = useFormattingLocale();
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const categories = sortContextCategories(usage.categories);
  const cells = allocateContextCells(categories, usage.maxTokens);
  const kindById = new Map(usage.categories.map((category) => [category.id, category.kind]));
  const label = (category: ProviderContextUsageCategory) => {
    const key = CATEGORY_LABEL[category.id];
    return key === undefined ? category.name : m(key);
  };
  const percent = (tokens: number) =>
    (tokens / usage.maxTokens).toLocaleString(locale, {
      style: "percent",
      maximumFractionDigits: tokens / usage.maxTokens < 0.01 ? 1 : 0,
    });

  return (
    <div className="flex flex-col px-2.5">
      <Collapsible open={open}>
        <CollapsiblePanel id={panelId}>
          <div className="flex flex-col gap-2 pt-1.5">
            <div
              aria-hidden
              className="grid gap-0.5"
              style={{ gridTemplateColumns: `repeat(${CONTEXT_GRID_COLUMNS}, minmax(0, 1fr))` }}
            >
              {cells.map((id, index) => (
                <span
                  // Cells are positional; the same index always holds the same slot of the window.
                  // oxlint-disable-next-line react/no-array-index-key
                  key={index}
                  className={cn(
                    "aspect-square rounded-xs transition-opacity",
                    categoryColor({
                      id: id ?? "free_space",
                      kind: id === null ? "free" : (kindById.get(id) ?? "used"),
                    }),
                    highlighted !== null && id !== highlighted && "opacity-25",
                    isCompacting &&
                      id !== null &&
                      kindById.get(id) === "used" &&
                      "motion-safe:animate-pulse",
                  )}
                />
              ))}
            </div>
            <ul className="flex flex-col text-xs">
              {categories.map((category) => (
                <li
                  key={category.id}
                  onPointerEnter={() => setHighlighted(category.id)}
                  onPointerLeave={() => setHighlighted(null)}
                >
                  <Collapsible disabled={category.items.length === 0}>
                    <CollapsibleTrigger
                      className="group flex h-6 w-full items-center gap-2 rounded-md px-1 text-start outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:hover:bg-transparent dark:hover:bg-white/[0.08]"
                      onFocus={() => setHighlighted(category.id)}
                      onBlur={() => setHighlighted(null)}
                    >
                      <ChevronRightIcon
                        aria-hidden
                        className={cn(
                          "size-3 shrink-0 text-muted-foreground transition-transform group-data-panel-open:rotate-90",
                          category.items.length === 0 && "invisible",
                        )}
                      />
                      <span
                        aria-hidden
                        className={cn("size-2 shrink-0 rounded-xs", categoryColor(category))}
                      />
                      <span className="min-w-0 flex-1 truncate text-muted-foreground">
                        {label(category)}
                      </span>
                      <span className="tabular-nums text-foreground/80">
                        {formatContextWindowTokens(category.tokens, formattingLocale)}
                      </span>
                      <span className="w-9 text-end tabular-nums text-muted-foreground">
                        {percent(category.tokens)}
                      </span>
                    </CollapsibleTrigger>
                    {category.items.length > 0 ? (
                      <CollapsiblePanel>
                        <ul className="flex flex-col pb-1 pl-10">
                          {category.items.map((item) => (
                            <li key={item.label} className="flex h-5 items-center gap-2 pr-12">
                              <span className="min-w-0 flex-1 truncate text-muted-foreground">
                                {item.label}
                              </span>
                              <span className="tabular-nums text-muted-foreground">
                                {formatContextWindowTokens(item.tokens, formattingLocale)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </CollapsiblePanel>
                    ) : null}
                  </Collapsible>
                </li>
              ))}
            </ul>
          </div>
        </CollapsiblePanel>
      </Collapsible>
      {onCompact !== null || isCompacting ? (
        <div className="flex justify-end pt-2">
          <Button
            size="micro"
            variant="outline"
            disabled={isCompacting || onCompact === null}
            onClick={() => onCompact?.()}
          >
            {isCompacting
              ? gt`Compacting…`
              : gt({ context: "compact the context window" })`Compact`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
