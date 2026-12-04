import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, OrchestrationV2RunStatus, ScopedThreadRef } from "@t3tools/contracts";
import { secondTick, toServerClock } from "@t3tools/client-runtime/clock";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { T, msg, part, plural, useGT, useLocale, useMessages, type Msg } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon, ClockIcon, FlameIcon } from "lucide-react";
import { Fragment, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";

import { useThreadVisibleTurnItems } from "../../state/entities";
import type { MessageResolver } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  deriveThreadTrace,
  layoutTraceBars,
  traceProjectionIsLive,
  visibleTraceRows,
  type TraceMeasure,
  type TraceRow,
  type ThreadTrace,
} from "./threadTrace.logic";

const neverSubscribe = () => () => {};
const serverSnapshot = () => 0;

const STATUS_LABELS = {
  preparing: msg({ context: "a turn that is setting up" })`Preparing`,
  queued: msg({ context: "a turn waiting in line" })`Queued`,
  starting: msg({ context: "a turn whose provider is starting" })`Starting`,
  idle: msg({ context: "a step that has not started" })`Idle`,
  pending: msg({ context: "a step waiting to start" })`Pending`,
  running: msg({ context: "a step in progress" })`Running`,
  waiting: msg({ context: "a step waiting on the user" })`Waiting`,
  completed: msg({ context: "a step that finished" })`Completed`,
  failed: msg({ context: "a step that failed" })`Failed`,
  cancelled: msg({ context: "a step that was cancelled" })`Cancelled`,
  interrupted: msg({ context: "a step that was interrupted" })`Interrupted`,
  rolled_back: msg({ context: "a turn that was rolled back" })`Rolled back`,
  superseded: msg({ context: "an attempt replaced by a newer one" })`Superseded`,
} satisfies Partial<Record<OrchestrationV2RunStatus | string, string | Msg>>;

function statusLabel(status: string, resolve: MessageResolver): string {
  const label = STATUS_LABELS[status as keyof typeof STATUS_LABELS];
  return label === undefined ? status : resolve(label);
}

function initialMeasure(trace: ThreadTrace): TraceMeasure {
  if (trace.costUsd !== null || trace.reportedCost !== null) return "cost";
  if (trace.tokens !== null) return "tokens";
  return "time";
}

function RowBar({
  start,
  size,
  tone,
}: {
  readonly start: number;
  readonly size: number;
  readonly tone: string;
}) {
  if (!(size > 0)) return null;
  return (
    <span
      aria-hidden
      data-trace-bar
      className={cn("pointer-events-none absolute bottom-0.5 h-1.5 rounded-full", tone)}
      style={{ left: `${start * 100}%`, width: `${Math.max(size * 100, 0.4)}%` }}
    />
  );
}

function rowTone(row: TraceRow): string {
  if (row.status === "failed" || row.status === "interrupted" || row.status === "cancelled") {
    return "bg-destructive/35";
  }
  if (row.status === "pending" || row.status === "waiting" || row.status === "queued") {
    return "bg-amber-500/35";
  }
  if (row.kind === "turn") return "bg-foreground/20";
  if (row.kind === "subagent") return "bg-violet-500/30";
  return "bg-primary/25";
}

function statusDotTone(status: string): string {
  if (status === "failed" || status === "interrupted" || status === "cancelled") {
    return "bg-destructive";
  }
  if (status === "pending" || status === "waiting" || status === "queued") {
    return "bg-amber-500";
  }
  if (status === "running" || status === "starting") return "bg-primary";
  return "bg-muted-foreground/30";
}

export function ThreadTracePanel({
  threadRef,
  environmentId,
  projection,
  bottomInset,
  workspaceRoot,
}: {
  readonly threadRef: ScopedThreadRef | null;
  readonly environmentId: EnvironmentId;
  readonly projection: ThreadStructure | null;
  readonly bottomInset: number;
  readonly workspaceRoot: string | undefined;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const locale = useLocale();
  const live = projection !== null && traceProjectionIsLive(projection);
  const tick = useSyncExternalStore(
    live ? secondTick.subscribe : neverSubscribe,
    secondTick.getSnapshot,
    serverSnapshot,
  );
  const nowMs = toServerClock(environmentId, tick);
  const prices =
    useAtomValue(serverEnvironment.settingsValueAtom(environmentId))?.usagePriceOverrides ?? null;
  const trace =
    projection === null
      ? null
      : deriveThreadTrace(projection, nowMs, resolve, prices, workspaceRoot);
  const [measure, setMeasure] = useState<TraceMeasure>(() =>
    trace === null ? "time" : initialMeasure(trace),
  );
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const rowElements = useRef(new Map<string, HTMLDivElement>());

  if (trace === null || trace.rows.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-background ps-(--chat-lane-inset-start) pe-(--chat-lane-inset-end)">
        <div className="flex flex-1 flex-col items-center justify-center gap-1 px-6 text-center">
          <p className="text-sm text-muted-foreground">
            <T>No turns yet</T>
          </p>
          <p className="max-w-sm text-xs text-muted-foreground/70">
            <T>The trace fills in as the agent works.</T>
          </p>
        </div>
      </div>
    );
  }

  const rows = visibleTraceRows(trace.rows, collapsed);
  const bars = layoutTraceBars(rows, measure);
  const focusedIndex = rows.findIndex((row) => row.id === focusedId);
  const tabStopId = rows[focusedIndex >= 0 ? focusedIndex : 0]?.id ?? null;
  const costPriced = measure === "cost" && trace.costUsd !== null;
  const costUnknown = measure === "cost" && trace.costUsd === null && trace.reportedCost === null;
  const costIsTotalOnly =
    measure === "cost" && trace.costUsd === null && trace.reportedCost !== null;

  const focusRow = (id: string) => {
    setFocusedId(id);
    rowElements.current.get(id)?.focus();
  };
  const toggleCollapsed = (id: string) => {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const handleRowKeyDown = (event: KeyboardEvent<HTMLDivElement>, row: TraceRow, index: number) => {
    const hasChildren = trace.rows.some((candidate) => candidate.parentId === row.id);
    switch (event.key) {
      case "ArrowDown": {
        const next = rows[index + 1];
        if (next) focusRow(next.id);
        break;
      }
      case "ArrowUp": {
        const previous = rows[index - 1];
        if (previous) focusRow(previous.id);
        break;
      }
      case "Home": {
        const first = rows[0];
        if (first) focusRow(first.id);
        break;
      }
      case "End": {
        const last = rows[rows.length - 1];
        if (last) focusRow(last.id);
        break;
      }
      case "ArrowRight": {
        if (hasChildren && collapsed.has(row.id)) {
          toggleCollapsed(row.id);
        } else if (hasChildren) {
          const child = rows.find((candidate) => candidate.parentId === row.id);
          if (child) focusRow(child.id);
        }
        break;
      }
      case "ArrowLeft": {
        if (hasChildren && !collapsed.has(row.id)) {
          toggleCollapsed(row.id);
        } else if (row.parentId !== null) {
          focusRow(row.parentId);
        }
        break;
      }
      case "Enter":
      case " ": {
        setSelectedId((previous) => (previous === row.id ? null : row.id));
        break;
      }
      default:
        return;
    }
    event.preventDefault();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background ps-(--chat-lane-inset-start) pe-(--chat-lane-inset-end)">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border/50 px-3 py-2">
        <ToggleGroup
          aria-label={gt`Trace measure`}
          className="shrink-0"
          value={[measure]}
          onValueChange={(value) => {
            const next = value[0];
            if (next === "time" || next === "tokens" || next === "cost") setMeasure(next);
          }}
        >
          <Toggle value="time">
            <T>Time</T>
          </Toggle>
          <Toggle value="tokens">
            <T>Tokens</T>
          </Toggle>
          <Toggle value="cost">
            <T>Cost</T>
          </Toggle>
        </ToggleGroup>
        <div className="ms-auto flex min-w-0 flex-wrap items-center gap-x-2 text-2xs text-muted-foreground tabular-nums">
          <span>
            {gt`${plural(
              { count: trace.turnCount },
              {
                one: part`${{ count: trace.turnCount }} turn`,
                other: part`${{ count: trace.turnCount }} turns`,
              },
            )}`}
          </span>
          <span aria-hidden>·</span>
          <span>{formatDuration(trace.durationMs, resolve)}</span>
          {trace.tokens !== null ? (
            <>
              <span aria-hidden>·</span>
              <span>{gt`${{ tokens: formatTokens(trace.tokens) }} tokens`}</span>
            </>
          ) : null}
        </div>
      </div>

      {costUnknown ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-1 px-6 text-center">
          <p className="text-sm font-medium text-foreground">
            <T>Cost isn't reported</T>
          </p>
          <p className="max-w-sm text-xs text-muted-foreground">
            {trace.tokens === null ? (
              <T>This provider doesn't report token usage for its turns.</T>
            ) : (
              <T>
                This provider doesn't report what each turn cost. Set a price for this model on the
                Usage page to see it here. Tokens are still exact.
              </T>
            )}
          </p>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-2">
          {costPriced && trace.costUsd !== null ? (
            <p className="mb-2 px-2 text-2xs text-muted-foreground">
              <T>Priced from your Usage price overrides.</T>{" "}
              <span className="font-medium text-foreground tabular-nums">
                {formatUsd(trace.costUsd, locale)}
              </span>
            </p>
          ) : null}
          {costIsTotalOnly && trace.reportedCost !== null ? (
            <p className="mb-2 px-2 text-2xs text-muted-foreground">
              <T>
                The provider reports one total for the conversation. Set a price for this model on
                the Usage page to see each turn.
              </T>{" "}
              <span className="font-medium text-foreground tabular-nums">
                {trace.reportedCost.currency === "USD"
                  ? formatUsd(trace.reportedCost.amount, locale)
                  : `${trace.reportedCost.amount.toFixed(2)} ${trace.reportedCost.currency}`}
              </span>
            </p>
          ) : null}
          {measure === "tokens" && trace.tokens === null ? (
            <p className="mb-2 px-2 text-2xs text-muted-foreground">
              <T>This provider doesn't report token usage for its turns.</T>
            </p>
          ) : null}
          <div role="tree" aria-label={gt`Thread trace`} aria-multiselectable={false}>
            {rows.map((row, index) => {
              const hasChildren = trace.rows.some((candidate) => candidate.parentId === row.id);
              const expanded = !collapsed.has(row.id);
              const bar = bars.get(row.id);
              const metric =
                measure === "time"
                  ? row.durationMs === null
                    ? null
                    : formatDuration(row.durationMs, resolve)
                  : measure === "tokens"
                    ? row.tokens === null
                      ? null
                      : formatTokens(row.tokens)
                    : row.costUsd === null
                      ? null
                      : formatUsd(row.costUsd, locale);
              const slowest = measure === "time" && trace.marks.slowestRowId === row.id;
              const costliest =
                (measure === "tokens" || measure === "cost") &&
                trace.marks.costliestRowId === row.id;
              return (
                <Fragment key={row.id}>
                  <div
                    ref={(node) => {
                      if (node === null) rowElements.current.delete(row.id);
                      else rowElements.current.set(row.id, node);
                    }}
                    role="treeitem"
                    aria-level={row.depth + 1}
                    aria-expanded={hasChildren ? expanded : undefined}
                    aria-selected={selectedId === row.id}
                    tabIndex={row.id === tabStopId ? 0 : -1}
                    data-trace-row={row.kind}
                    className={cn(
                      "group/row relative flex h-8 min-w-0 items-center gap-1.5 rounded-md pe-2 text-xs outline-none",
                      "hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      selectedId === row.id && "bg-accent/45",
                      row.live && "text-foreground",
                    )}
                    style={{ paddingInlineStart: 6 + row.depth * 14 }}
                    onClick={() => {
                      setFocusedId(row.id);
                      setSelectedId((previous) => (previous === row.id ? null : row.id));
                    }}
                    onFocus={() => setFocusedId(row.id)}
                    onKeyDown={(event) => handleRowKeyDown(event, row, index)}
                  >
                    {bar ? <RowBar start={bar.start} size={bar.size} tone={rowTone(row)} /> : null}
                    {hasChildren ? (
                      <button
                        type="button"
                        tabIndex={-1}
                        aria-label={expanded ? gt`Collapse step` : gt`Expand step`}
                        className="relative z-10 -me-1 flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground/70 hover:text-foreground"
                        onClick={(event) => {
                          event.stopPropagation();
                          toggleCollapsed(row.id);
                        }}
                      >
                        {expanded ? (
                          <ChevronDownIcon aria-hidden className="size-3" />
                        ) : (
                          <ChevronRightIcon aria-hidden className="size-3" />
                        )}
                      </button>
                    ) : (
                      <span aria-hidden className="size-4 shrink-0" />
                    )}
                    <span
                      aria-hidden
                      className={cn(
                        "relative z-10 size-1.5 shrink-0 rounded-full",
                        statusDotTone(row.status),
                      )}
                    />
                    <span
                      className={cn(
                        "relative z-10 min-w-0 flex-1 truncate",
                        row.kind === "turn" ? "font-medium text-foreground" : "text-foreground/85",
                        (row.status === "failed" ||
                          row.status === "interrupted" ||
                          row.status === "cancelled") &&
                          "text-muted-foreground line-through decoration-destructive/50",
                      )}
                    >
                      {row.label}
                    </span>
                    {slowest || costliest ? (
                      <span
                        className={cn(
                          "relative z-10 flex shrink-0 items-center gap-0.5 rounded-full px-1.5 text-3xs font-medium tabular-nums",
                          slowest
                            ? "bg-warning/15 text-warning-foreground"
                            : "bg-error-surface text-error",
                        )}
                      >
                        {slowest ? (
                          <>
                            <ClockIcon aria-hidden className="size-2.5" />
                            <T>Slowest</T>
                          </>
                        ) : (
                          <>
                            <FlameIcon aria-hidden className="size-2.5" />
                            {measure === "cost" ? <T>Most expensive</T> : <T>Most tokens</T>}
                          </>
                        )}
                      </span>
                    ) : null}
                    <span className="relative z-10 hidden shrink-0 text-3xs text-muted-foreground/60 sm:inline">
                      {row.typeLabel}
                    </span>
                    <span className="relative z-10 w-12 shrink-0 text-end text-3xs text-muted-foreground tabular-nums">
                      {metric ?? ""}
                    </span>
                  </div>
                  {selectedId === row.id ? (
                    <TraceDetails
                      row={row}
                      threadRef={threadRef}
                      measure={measure}
                      locale={locale}
                      resolve={resolve}
                    />
                  ) : null}
                </Fragment>
              );
            })}
          </div>
          <div aria-hidden style={{ height: bottomInset }} />
        </div>
      )}
    </div>
  );
}

function TraceDetails({
  row,
  threadRef,
  measure,
  locale,
  resolve,
}: {
  readonly row: TraceRow;
  readonly threadRef: ScopedThreadRef | null;
  readonly measure: TraceMeasure;
  readonly locale: string;
  readonly resolve: MessageResolver;
}) {
  const gt = useGT();
  const visibleItems = useThreadVisibleTurnItems(threadRef);
  const liveItem = row.textItemId
    ? visibleItems.find((visible) => visible.item.id === row.textItemId)?.item
    : undefined;
  const liveText =
    liveItem !== undefined &&
    (liveItem.type === "assistant_message" || liveItem.type === "reasoning")
      ? liveItem.text
      : null;
  const output = liveText ?? row.output;
  const metric =
    measure === "tokens"
      ? row.tokens === null
        ? null
        : `${formatTokens(row.tokens)} tokens`
      : measure === "cost"
        ? row.costUsd === null
          ? null
          : row.costUsd.toLocaleString(locale, { style: "currency", currency: "USD" })
        : null;

  return (
    <div className="mx-2 mb-1 rounded-md border border-border/60 bg-card/60 px-2.5 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-3xs text-muted-foreground tabular-nums">
        <span className="font-medium text-foreground/80">{row.typeLabel}</span>
        <span>{statusLabel(row.status, resolve)}</span>
        {row.durationMs !== null ? <span>{formatDuration(row.durationMs, resolve)}</span> : null}
        {metric === null ? null : <span>{metric}</span>}
      </div>
      {row.input ? <Preview label={gt`Input`} text={row.input} /> : null}
      {output ? <Preview label={gt`Output`} text={output} /> : null}
      {row.input === null && output === null ? (
        <p className="mt-1.5 text-3xs text-muted-foreground/70">
          <T>No preview for this step.</T>
        </p>
      ) : null}
    </div>
  );
}

function Preview({ label, text }: { readonly label: string; readonly text: string }) {
  return (
    <div className="mt-1.5">
      <div className="text-3xs font-medium text-muted-foreground">{label}</div>
      <pre className="mt-0.5 max-h-40 overflow-auto whitespace-pre-wrap wrap-anywhere rounded bg-muted/40 p-1.5 font-mono text-3xs/4 text-foreground/80">
        {text}
      </pre>
    </div>
  );
}
