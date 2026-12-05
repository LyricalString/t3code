import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, OrchestrationV2RunStatus, ScopedThreadRef } from "@t3tools/contracts";
import { secondTick, toServerClock } from "@t3tools/client-runtime/clock";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { formatPercent, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { T, msg, part, plural, useGT, useLocale, useMessages, type Msg } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useState, useSyncExternalStore } from "react";

import { useThreadVisibleTurnItems } from "../../state/entities";
import type { MessageResolver } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  deriveThreadTrace,
  isFailedStatus,
  traceProjectionIsLive,
  distinctLabels,
  IDLE_GAP_MS,
  traceSinks,
  turnActivity,
  type TraceCategory,
  type TraceMeasure,
  type TraceRow,
  type TraceUsageParts,
  type ThreadTrace,
} from "./threadTrace.logic";

const neverSubscribe = () => () => {};
const serverSnapshot = () => 0;
const STEP_PAGE = 80;
const SINK_PAGE = 8;
const SINK_STEPS = 10;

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

const CATEGORY_STYLES: Record<
  TraceCategory,
  { readonly label: string | Msg; readonly tone: string }
> = {
  model: {
    label: msg({ context: "trace time the model spent generating, outside any tool" })`Model`,
    tone: "bg-muted-foreground/35",
  },
  reasoning: {
    label: msg({ context: "trace time spent reasoning" })`Reasoning`,
    tone: "bg-violet-500",
  },
  response: {
    label: msg({ context: "trace time spent writing the response" })`Response`,
    tone: "bg-sky-500",
  },
  command: {
    label: msg({ context: "trace time spent running shell commands" })`Commands`,
    tone: "bg-amber-500",
  },
  edit: {
    label: msg({ context: "trace time spent editing files" })`Edits`,
    tone: "bg-emerald-500",
  },
  search: {
    label: msg({ context: "trace time spent searching files or the web" })`Search`,
    tone: "bg-cyan-500",
  },
  tool: { label: msg({ context: "trace time spent in tool calls" })`Tools`, tone: "bg-blue-500" },
  subagent: {
    label: msg({ context: "trace time spent in sub-agents" })`Sub-agents`,
    tone: "bg-pink-500",
  },
  waiting: {
    label: msg({ context: "trace time spent waiting on the user" })`Waiting on you`,
    tone: "bg-orange-400",
  },
  idle: {
    label: msg({
      context: "trace time a turn sat open with no recorded activity for minutes",
    })`Quiet`,
    tone: "bg-muted-foreground/15",
  },
  other: {
    label: msg({ context: "trace time spent on other steps" })`Other`,
    tone: "bg-slate-400",
  },
};

const USAGE_PARTS: ReadonlyArray<{
  readonly key: keyof TraceUsageParts;
  readonly label: string | Msg;
  readonly tone: string;
}> = [
  {
    key: "cacheRead",
    label: msg({ context: "input tokens served from the prompt cache" })`Cache read`,
    tone: "bg-sky-500/40",
  },
  {
    key: "freshInput",
    label: msg({ context: "input tokens not served from cache" })`Input`,
    tone: "bg-sky-500",
  },
  {
    key: "cacheWrite",
    label: msg({ context: "input tokens written to the prompt cache" })`Cache write`,
    tone: "bg-indigo-500",
  },
  {
    key: "output",
    label: msg({ context: "tokens the model generated" })`Output`,
    tone: "bg-emerald-500",
  },
];

interface StackPart {
  readonly key: string;
  readonly label: string;
  readonly tone: string;
  readonly value: number;
}

function statusLabel(status: string, resolve: MessageResolver): string {
  const label = STATUS_LABELS[status as keyof typeof STATUS_LABELS];
  return label === undefined ? status : resolve(label);
}

function initialMeasure(trace: ThreadTrace): TraceMeasure {
  if (trace.costUsd !== null || trace.reportedCost !== null) return "cost";
  if (trace.tokens !== null) return "tokens";
  return "time";
}

function measureValue(row: TraceRow, measure: TraceMeasure): number | null {
  if (measure === "time") return row.durationMs;
  if (measure === "tokens") return row.tokens;
  return row.costUsd;
}

function usageStack(parts: TraceUsageParts | null, resolve: MessageResolver): StackPart[] {
  if (parts === null) return [];
  return USAGE_PARTS.map((entry) => ({
    key: entry.key,
    label: resolve(entry.label),
    tone: entry.tone,
    value: parts[entry.key],
  })).filter((entry) => entry.value > 0);
}

function timeStack(parts: ThreadTrace["timeParts"] | null, resolve: MessageResolver): StackPart[] {
  return (parts ?? [])
    .filter((entry) => entry.ms > 0)
    .map((entry) => ({
      key: entry.category,
      label: resolve(CATEGORY_STYLES[entry.category].label),
      tone: CATEGORY_STYLES[entry.category].tone,
      value: entry.ms,
    }));
}

function StackedBar({
  parts,
  className,
}: {
  readonly parts: readonly StackPart[];
  readonly className?: string;
}) {
  const total = parts.reduce((sum, entry) => sum + entry.value, 0);
  if (!(total > 0)) return null;
  return (
    <div aria-hidden className={cn("flex overflow-hidden rounded-sm bg-muted/50", className)}>
      {parts.map((entry) => (
        <span
          key={entry.key}
          className={cn("h-full min-w-px", entry.tone)}
          style={{ width: `${(entry.value / total) * 100}%` }}
        />
      ))}
    </div>
  );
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
  const [pickedMeasure, setMeasure] = useState<TraceMeasure | null>(null);
  const [toggledTurns, setOpenTurns] = useState<ReadonlySet<string> | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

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

  const turns = trace.rows.filter((row) => row.kind === "turn");
  const measure = pickedMeasure ?? initialMeasure(trace);
  const openTurns = toggledTurns ?? new Set(turns.length === 1 && turns[0] ? [turns[0].id] : []);
  const stepsByTurn = new Map<string, TraceRow[]>();
  for (const row of trace.rows) {
    if (row.kind === "turn") continue;
    const list = stepsByTurn.get(row.turnId);
    if (list) list.push(row);
    else stepsByTurn.set(row.turnId, [row]);
  }
  const maxValue = Math.max(0, ...turns.map((turn) => measureValue(turn, measure) ?? 0));
  const formatValue = (value: number | null, which: TraceMeasure) =>
    value === null
      ? null
      : which === "time"
        ? formatDuration(value, resolve)
        : which === "tokens"
          ? formatTokens(value)
          : formatUsd(value, locale);

  const summaryParts =
    measure === "time"
      ? timeStack(trace.timeParts, resolve)
      : usageStack(measure === "tokens" ? trace.usage : trace.costParts, resolve);
  const summaryTotal = summaryParts.reduce((sum, entry) => sum + entry.value, 0);

  const toggleTurn = (id: string) =>
    setOpenTurns(() => {
      const next = new Set(openTurns);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background ps-(--chat-lane-inset-start) pe-(--chat-lane-inset-end)">
      <div className="border-b border-border/50">
        <div className="mx-auto flex w-full max-w-[46rem] flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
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
            {trace.costUsd !== null ? (
              <>
                <span aria-hidden>·</span>
                <span>{formatUsd(trace.costUsd, locale)}</span>
              </>
            ) : null}
          </div>
        </div>
      </div>

      <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto w-full max-w-[46rem] px-3 py-3">
          <section className="mb-4">
            {summaryTotal > 0 ? (
              <>
                <StackedBar parts={summaryParts} className="h-3" />
                <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-2xs text-muted-foreground tabular-nums">
                  {summaryParts.map((entry) => (
                    <li key={entry.key} className="flex items-center gap-1.5">
                      <span aria-hidden className={cn("size-2 rounded-xs", entry.tone)} />
                      <span className="text-foreground/80">{entry.label}</span>
                      <span>{formatValue(entry.value, measure)}</span>
                      <span className="text-muted-foreground/60">
                        {formatPercent(entry.value / summaryTotal, 0)}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            <MeasureNote trace={trace} measure={measure} locale={locale} />
          </section>

          <TimeSinks
            trace={trace}
            selectedId={selectedId}
            onSelect={(id) => setSelectedId((previous) => (previous === id ? null : id))}
            threadRef={threadRef}
            measure={measure}
            locale={locale}
            resolve={resolve}
          />

          <h3 className="mb-1 px-2 text-xs font-medium text-foreground">
            <T>Turns</T>
          </h3>

          <ol className="flex flex-col gap-1">
            {turns.map((turn, index) => {
              const open = openTurns.has(turn.id);
              const steps = stepsByTurn.get(turn.turnId) ?? [];
              const value = measureValue(turn, measure);
              const width = maxValue > 0 && value !== null ? value / maxValue : 0;
              const failed = isFailedStatus(turn.status);
              const showStatus = turn.live || failed || turn.status !== "completed";
              return (
                <li key={turn.id} className="rounded-md">
                  <button
                    type="button"
                    aria-expanded={open}
                    className={cn(
                      "group/turn flex w-full min-w-0 flex-col gap-1.5 rounded-md px-2 py-2 text-start outline-none",
                      "hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      open && "bg-accent/20",
                    )}
                    onClick={() => toggleTurn(turn.id)}
                  >
                    <span className="flex w-full min-w-0 items-center gap-2 text-xs">
                      <ChevronRightIcon
                        aria-hidden
                        className={cn(
                          "size-3.5 shrink-0 text-muted-foreground/70",
                          open && "rotate-90",
                        )}
                      />
                      <span className="w-5 shrink-0 text-end text-2xs text-muted-foreground/60 tabular-nums">
                        {index + 1}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                        {turn.label}
                      </span>
                      {showStatus ? (
                        <span
                          className={cn(
                            "shrink-0 rounded-full px-1.5 text-3xs font-medium",
                            failed
                              ? "bg-destructive/10 text-destructive"
                              : "bg-muted text-muted-foreground",
                          )}
                        >
                          {statusLabel(turn.status, resolve)}
                        </span>
                      ) : null}
                      <TurnMetrics turn={turn} measure={measure} formatValue={formatValue} />
                    </span>
                    <span className="flex w-full items-center ps-13">
                      <TurnBar
                        turn={turn}
                        steps={steps}
                        measure={measure}
                        width={width}
                        resolve={resolve}
                      />
                    </span>
                  </button>
                  {open ? (
                    <TurnSteps
                      steps={steps}
                      selectedId={selectedId}
                      onSelect={(id) => setSelectedId((previous) => (previous === id ? null : id))}
                      threadRef={threadRef}
                      measure={measure}
                      locale={locale}
                      resolve={resolve}
                    />
                  ) : null}
                </li>
              );
            })}
          </ol>
        </div>
        <div aria-hidden style={{ height: bottomInset }} />
      </div>
    </div>
  );
}

function MeasureNote({
  trace,
  measure,
  locale,
}: {
  readonly trace: ThreadTrace;
  readonly measure: TraceMeasure;
  readonly locale: string;
}) {
  if (measure === "tokens" && trace.tokens === null) {
    return (
      <p className="text-2xs text-muted-foreground">
        <T>This provider doesn't report token usage for its turns.</T>
      </p>
    );
  }
  if (measure !== "cost" || trace.costUsd !== null) return null;
  if (trace.reportedCost !== null) {
    return (
      <p className="text-2xs text-muted-foreground">
        <T>
          The provider reports one total for the conversation. Set a price for this model on the
          Usage page to see each turn.
        </T>{" "}
        <span className="font-medium text-foreground tabular-nums">
          {trace.reportedCost.currency === "USD"
            ? formatUsd(trace.reportedCost.amount, locale)
            : `${trace.reportedCost.amount.toFixed(2)} ${trace.reportedCost.currency}`}
        </span>
      </p>
    );
  }
  return (
    <p className="text-2xs text-muted-foreground">
      {trace.tokens === null ? (
        <T>This provider doesn't report token usage for its turns.</T>
      ) : (
        <T>
          This provider doesn't report what each turn cost. Set a price for this model on the Usage
          page to see it here.
        </T>
      )}
    </p>
  );
}

function TurnMetrics({
  turn,
  measure,
  formatValue,
}: {
  readonly turn: TraceRow;
  readonly measure: TraceMeasure;
  readonly formatValue: (value: number | null, which: TraceMeasure) => string | null;
}) {
  const cells: ReadonlyArray<readonly [TraceMeasure, number | null]> = [
    ["time", turn.durationMs],
    ["tokens", turn.tokens],
    ["cost", turn.costUsd],
  ];
  return (
    <span className="flex shrink-0 items-center gap-3 text-2xs tabular-nums">
      {cells.map(([which, value]) => (
        <span
          key={which}
          className={cn(
            "w-16 text-end whitespace-nowrap",
            which === measure ? "font-medium text-foreground" : "text-muted-foreground/70",
            which !== measure && "hidden sm:inline",
          )}
        >
          {formatValue(value, which) ?? "-"}
        </span>
      ))}
    </span>
  );
}

function TurnBar({
  turn,
  steps,
  measure,
  width,
  resolve,
}: {
  readonly turn: TraceRow;
  readonly steps: readonly TraceRow[];
  readonly measure: TraceMeasure;
  readonly width: number;
  readonly resolve: MessageResolver;
}) {
  if (!(width > 0)) return <span aria-hidden className="h-3" />;
  const style = { width: `${Math.max(width * 100, 0.75)}%` };
  if (measure !== "time") {
    return (
      <span className="block h-3" style={style}>
        <StackedBar
          parts={usageStack(measure === "tokens" ? turn.usage : turn.costParts, resolve)}
          className="h-3"
        />
      </span>
    );
  }
  return (
    <span
      aria-hidden
      className={cn("relative block h-3 overflow-hidden rounded-sm", CATEGORY_STYLES.model.tone)}
      style={style}
    >
      {turnActivity(turn, steps).map((segment, index) => (
        <span
          // oxlint-disable-next-line react/no-array-index-key -- segments have no identity; parallel steps share a start
          key={index}
          className={cn(
            "absolute inset-y-0 min-w-px",
            segment.failed ? "bg-destructive" : CATEGORY_STYLES[segment.category].tone,
          )}
          style={{ left: `${segment.start * 100}%`, width: `${segment.size * 100}%` }}
        />
      ))}
    </span>
  );
}

function TurnSteps({
  steps,
  selectedId,
  onSelect,
  threadRef,
  measure,
  locale,
  resolve,
}: {
  readonly steps: readonly TraceRow[];
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  readonly threadRef: ScopedThreadRef | null;
  readonly measure: TraceMeasure;
  readonly locale: string;
  readonly resolve: MessageResolver;
}) {
  const gt = useGT();
  const [limit, setLimit] = useState(STEP_PAGE);
  if (steps.length === 0) {
    return (
      <p className="px-9 pb-2 text-2xs text-muted-foreground/70">
        <T>No steps recorded for this turn.</T>
      </p>
    );
  }
  const slowest = Math.max(0, ...steps.map((step) => step.durationMs ?? 0));
  return (
    <div className="mb-2 ms-6 border-s border-border/60 ps-2 pt-1">
      <StepList
        steps={steps.slice(0, limit)}
        maxMs={slowest}
        selectedId={selectedId}
        onSelect={onSelect}
        threadRef={threadRef}
        measure={measure}
        locale={locale}
        resolve={resolve}
      />
      {steps.length > limit ? (
        <button
          type="button"
          className="mt-1 rounded-sm px-1 text-2xs text-muted-foreground hover:text-foreground"
          onClick={() => setLimit((previous) => previous + STEP_PAGE)}
        >
          {gt`Show more (${{ count: steps.length - limit }} left)`}
        </button>
      ) : null}
    </div>
  );
}

function StepList({
  steps,
  maxMs,
  selectedId,
  onSelect,
  threadRef,
  measure,
  locale,
  resolve,
}: {
  readonly steps: readonly TraceRow[];
  readonly maxMs: number;
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  readonly threadRef: ScopedThreadRef | null;
  readonly measure: TraceMeasure;
  readonly locale: string;
  readonly resolve: MessageResolver;
}) {
  const labels = distinctLabels(steps.map((step) => step.label));
  return steps.map((step, index) => {
    const failed = isFailedStatus(step.status);
    const selected = selectedId === step.id;
    const share = maxMs > 0 && step.durationMs !== null ? step.durationMs / maxMs : 0;
    return (
      <div key={step.id}>
        <button
          type="button"
          aria-expanded={selected}
          className={cn(
            "grid h-6 w-full grid-cols-[minmax(0,3fr)_minmax(0,2fr)_5rem] items-center gap-x-3 rounded-sm px-1 text-start text-2xs outline-none",
            "hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            selected && "bg-accent/45",
          )}
          onClick={() => onSelect(step.id)}
        >
          <span
            className="flex min-w-0 items-center gap-1.5"
            style={{ paddingInlineStart: (step.depth - 1) * 12 }}
          >
            <span
              aria-hidden
              className={cn(
                "size-2 shrink-0 rounded-xs",
                failed ? "bg-destructive" : CATEGORY_STYLES[step.category].tone,
              )}
            />
            <span
              className={cn("min-w-0 truncate", failed ? "text-destructive" : "text-foreground/85")}
            >
              {labels[index]}
            </span>
          </span>
          <span aria-hidden className="h-2 rounded-xs bg-muted/40">
            {share > 0 ? (
              <span
                className={cn(
                  "block h-full min-w-0.5 rounded-xs",
                  failed ? "bg-destructive" : CATEGORY_STYLES[step.category].tone,
                )}
                style={{ width: `${share * 100}%` }}
              />
            ) : null}
          </span>
          <span className="text-end whitespace-nowrap text-muted-foreground tabular-nums">
            {step.durationMs === null ? "" : formatDuration(step.durationMs, resolve)}
          </span>
        </button>
        {selected ? (
          <TraceDetails
            row={step}
            threadRef={threadRef}
            measure={measure}
            locale={locale}
            resolve={resolve}
          />
        ) : null}
      </div>
    );
  });
}

function TimeSinks({
  trace,
  selectedId,
  onSelect,
  threadRef,
  measure,
  locale,
  resolve,
}: {
  readonly trace: ThreadTrace;
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  readonly threadRef: ScopedThreadRef | null;
  readonly measure: TraceMeasure;
  readonly locale: string;
  readonly resolve: MessageResolver;
}) {
  const gt = useGT();
  const [showAll, setShowAll] = useState(false);
  const [openSink, setOpenSink] = useState<string | null>(null);
  const gapSink = (category: "model" | "idle", label: string) => ({
    key: category,
    label,
    category,
    count: 0,
    failed: 0,
    totalMs: trace.timeParts.find((entry) => entry.category === category)?.ms ?? 0,
    steps: [],
  });
  const sinks = [
    ...traceSinks(trace.rows),
    gapSink("model", gt`Model, between steps`),
    gapSink(
      "idle",
      gt`Quiet, no activity recorded for ${{ minutes: IDLE_GAP_MS / 60_000 }}+ minutes`,
    ),
  ]
    .filter((sink) => sink.totalMs > 0)
    .sort((left, right) => right.totalMs - left.totalMs);
  // Parallel steps overlap, so shares are of the summed sinks rather than wall-clock time.
  const total = sinks.reduce((sum, sink) => sum + sink.totalMs, 0);
  if (sinks.length === 0 || !(total > 0)) return null;
  const biggest = sinks[0]?.totalMs ?? 0;
  const sinkRowClass =
    "grid h-7 w-full grid-cols-[minmax(0,3fr)_minmax(0,2fr)_5rem_2.5rem] items-center gap-x-3 rounded-sm px-2 text-start text-xs outline-none";
  const shown = showAll ? sinks : sinks.slice(0, SINK_PAGE);
  return (
    <section className="mb-5">
      <h3 className="mb-1 px-2 text-xs font-medium text-foreground">
        <T>Where the time went</T>
      </h3>
      <ul className="flex flex-col">
        {shown.map((sink) => {
          const open = openSink === sink.key;
          const expandable = sink.steps.length > 0;
          const row = (
            <>
              <span className="flex min-w-0 items-center gap-1.5">
                <span
                  aria-hidden
                  className={cn(
                    "size-2.5 shrink-0 rounded-xs",
                    CATEGORY_STYLES[sink.category].tone,
                  )}
                />
                <span
                  className={cn(
                    "min-w-0 truncate text-foreground/90",
                    sink.category === "command" && "font-mono text-2xs",
                  )}
                >
                  {sink.label}
                </span>
                {sink.count > 1 ? (
                  <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                    ×{sink.count}
                  </span>
                ) : null}
                {sink.failed > 0 ? (
                  <span className="shrink-0 rounded-full bg-destructive/10 px-1.5 text-3xs font-medium text-destructive tabular-nums">
                    {gt`${{ count: sink.failed }} failed`}
                  </span>
                ) : null}
              </span>
              <span aria-hidden className="h-2.5 rounded-xs bg-muted/40">
                <span
                  className={cn(
                    "block h-full min-w-0.5 rounded-xs",
                    CATEGORY_STYLES[sink.category].tone,
                  )}
                  style={{ width: `${(sink.totalMs / biggest) * 100}%` }}
                />
              </span>
              <span className="text-end whitespace-nowrap text-2xs font-medium text-foreground tabular-nums">
                {formatDuration(sink.totalMs, resolve)}
              </span>
              <span className="text-end text-2xs text-muted-foreground tabular-nums">
                {formatPercent(sink.totalMs / total, 0)}
              </span>
            </>
          );
          return (
            <li key={sink.key}>
              {expandable ? (
                <button
                  type="button"
                  aria-expanded={open}
                  className={cn(
                    sinkRowClass,
                    "hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    open && "bg-accent/20",
                  )}
                  onClick={() => setOpenSink(open ? null : sink.key)}
                >
                  {row}
                </button>
              ) : (
                <div className={sinkRowClass}>{row}</div>
              )}
              {open ? (
                <div className="mb-2 ms-4 border-s border-border/60 ps-2 pt-1">
                  <StepList
                    steps={sink.steps.slice(0, SINK_STEPS)}
                    maxMs={sink.steps[0]?.durationMs ?? 0}
                    selectedId={selectedId}
                    onSelect={onSelect}
                    threadRef={threadRef}
                    measure={measure}
                    locale={locale}
                    resolve={resolve}
                  />
                  {sink.steps.length > SINK_STEPS ? (
                    <p className="px-1 pt-1 text-3xs text-muted-foreground/70">
                      {gt`Slowest ${{ shown: SINK_STEPS }} of ${{ count: sink.steps.length }}`}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {sinks.length > SINK_PAGE ? (
        <button
          type="button"
          className="mt-1 rounded-sm px-2 text-2xs text-muted-foreground hover:text-foreground"
          onClick={() => setShowAll((previous) => !previous)}
        >
          {showAll ? gt`Show less` : gt`Show all (${{ count: sinks.length }})`}
        </button>
      ) : null}
    </section>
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
          : formatUsd(row.costUsd, locale)
        : null;

  return (
    <div className="mx-1 my-1 rounded-md border border-border/60 bg-card/60 px-2.5 py-2 text-xs">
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
