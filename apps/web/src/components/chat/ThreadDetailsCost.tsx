import { formatTokens, formatUsdPrecise } from "@t3tools/shared/usageFormat";
import { T, useGT, useLocale } from "gt-react";
import { ArrowUpRightIcon, ChevronDownIcon, CircleDollarSignIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  THREAD_DETAILS_PANEL_CHEVRON_CLASS,
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "./threadDetailsPanelStyles";
import type { ThreadCostBreakdown } from "./threadCost.logic";

/**
 * What this conversation has cost so far, collapsed to one total until asked for
 * the split between its own turns and the delegated threads it started.
 */
export function ThreadDetailsCost({
  breakdown,
  onOpenTrace,
}: {
  readonly breakdown: ThreadCostBreakdown | null;
  readonly onOpenTrace?: (() => void) | undefined;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [expanded, setExpanded] = useState(false);
  if (breakdown === null || !breakdown.spent) return null;

  return (
    <ThreadDetailsSection
      headingId="thread-details-cost-heading"
      title={gt`Cost`}
      showHeading={false}
    >
      <ThreadDetailsControl aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <CircleDollarSignIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
        <span className={cn(THREAD_DETAILS_PANEL_LABEL_CLASS, "min-w-0 flex-1 truncate text-left")}>
          {gt`Cost`}
        </span>
        <span className="shrink-0 text-xs font-semibold tabular-nums text-foreground">
          {breakdown.totalCost === null ? (
            <T>Unpriced</T>
          ) : (
            formatUsdPrecise(breakdown.totalCost, locale)
          )}
        </span>
        <ChevronDownIcon
          aria-hidden
          className={cn(
            THREAD_DETAILS_PANEL_CHEVRON_CLASS,
            "transition-transform",
            !expanded && "-rotate-90",
          )}
        />
      </ThreadDetailsControl>
      {expanded ? (
        <div className="flex flex-col ps-9 pe-2.5 pt-1 text-xs">
          <CostRow
            label={gt`This thread`}
            costUsd={breakdown.ownCost}
            tokens={breakdown.ownTokens}
            locale={locale}
          />
          {breakdown.childrenCount > 0 ? (
            <CostRow
              label={gt`Sub-agents`}
              costUsd={breakdown.childrenCost}
              tokens={breakdown.childrenTokens}
              locale={locale}
            />
          ) : null}
          {breakdown.unpricedTokens > 0 ? (
            <p className="py-1 text-3xs text-muted-foreground">
              {gt`${{ tokens: formatTokens(breakdown.unpricedTokens) }} tokens have no known price and are left out of cost.`}
            </p>
          ) : null}
          {onOpenTrace ? (
            <ThreadDetailsControl
              size="sm"
              variant="ghost"
              part="row"
              tone="muted"
              onClick={onOpenTrace}
              className="-ms-2.5"
            >
              <span className="min-w-0 flex-1 truncate text-left text-xs">{gt`Open in Trace`}</span>
              <ArrowUpRightIcon aria-hidden className="size-3 shrink-0" />
            </ThreadDetailsControl>
          ) : null}
        </div>
      ) : null}
    </ThreadDetailsSection>
  );
}

function CostRow({
  label,
  costUsd,
  tokens,
  locale,
}: {
  readonly label: string;
  readonly costUsd: number | null;
  readonly tokens: number | null;
  readonly locale: string;
}) {
  return (
    <div className="flex min-h-7 items-baseline justify-between gap-2">
      <span className="min-w-0 truncate text-muted-foreground">{label}</span>
      <span className="flex shrink-0 items-baseline gap-2 tabular-nums">
        {tokens === null ? null : (
          <span className="text-3xs text-muted-foreground">{formatTokens(tokens)}</span>
        )}
        <span className="text-foreground/85">
          {costUsd === null ? <T>Unpriced</T> : formatUsdPrecise(costUsd, locale)}
        </span>
      </span>
    </div>
  );
}
