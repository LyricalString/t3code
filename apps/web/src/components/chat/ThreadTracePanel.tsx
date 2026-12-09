import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useNavigate } from "@tanstack/react-router";
import type {
  EnvironmentId,
  OrchestrationV2RunStatus,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { formatPercent, formatTokens, formatUsdPrecise } from "@t3tools/shared/usageFormat";
import { T, msg, useGT, useLocale, useMessages, type Msg } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { useThreadHistory, useThreadVisibleTurnItems } from "../../state/entities";
import type { MessageResolver } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { roundCostUsd } from "./threadCost.logic";
import {
  costLedger,
  distinctLabels,
  ledgerValue,
  requestContext,
  foldedAxis,
  IDLE_GAP_MS,
  isFailedStatus,
  traceSinks,
  majorSinks,
  turnLanes,
  type FoldedAxis,
  type LedgerGrouping,
  type TraceCategory,
  type TraceMeasure,
  type TraceRow,
  type TraceUsageParts,
  type ThreadTrace,
} from "./threadTrace.logic";
import { useThreadTrace } from "./useThreadTrace";

const AGENT_SINKS = 5;
const SINK_PAGE = 8;
const SINK_STEPS = 10;
const REQUEST_PAGE = 40;
const LEDGER_PAGE = 12;
const LEDGER_TOP = 4;

const SHARE_LABEL = msg({ context: "a row's fraction of the total, as a column heading" })`Share`;

const LEDGER_GROUPINGS: ReadonlyArray<{
  readonly value: LedgerGrouping;
  readonly label: string | Msg;
}> = [
  { value: "tool", label: msg({ context: "group model requests by the tools they called" })`Tool` },
  { value: "turn", label: msg({ context: "group model requests by turn" })`Turn` },
  { value: "model", label: msg({ context: "group model requests by model" })`Model` },
  { value: "request", label: msg({ context: "list model requests one by one" })`Request` },
];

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
  if (measure === "time") return row.activeMs;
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
  const { trace } = useThreadTrace({
    environmentId,
    projection,
    workspaceRoot,
    tick: true,
  });
  const history = useThreadHistory(threadRef);
  const loadEarlier = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    label: "load earlier thread history",
    reportFailure: false,
  });
  const [loadingAll, setLoadingAll] = useState(false);
  const loadAllAbort = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Leaving Trace (a thread switch does too) stops paging the thread in.
  useEffect(() => () => loadAllAbort.current?.abort(), []);
  // Totals only cover turns the client holds, so the whole thread has to be paged in.
  const loadAll = async () => {
    if (threadRef === null) return;
    const abort = new AbortController();
    loadAllAbort.current = abort;
    setLoadingAll(true);
    for (let page = 0; page < 200; page += 1) {
      const result = await loadEarlier(
        { environmentId: threadRef.environmentId, input: { threadId: threadRef.threadId } },
        { signal: abort.signal },
      );
      if (result._tag === "Failure" || result.value._tag !== "loaded") break;
    }
    if (!abort.signal.aborted) setLoadingAll(false);
  };
  const [pickedMeasure, setMeasure] = useState<TraceMeasure | null>(null);
  const [grouping, setGrouping] = useState<LedgerGrouping>("tool");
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
  // A column no turn has a value for is noise.
  const columns = (["time", "tokens", "cost"] as const).filter(
    (which) => which === measure || turns.some((turn) => measureValue(turn, which) !== null),
  );
  const formatValue = (value: number | null, which: TraceMeasure) =>
    value === null
      ? null
      : which === "time"
        ? formatDuration(value, resolve)
        : which === "tokens"
          ? formatTokens(value)
          : formatUsdPrecise(value, locale);
  // A child thread's spend counts once, however many tasks were sent to it.
  const delegated = [
    ...new Map(
      trace.agents.flatMap((agent) =>
        agent.delegated && agent.thread
          ? [[`${agent.thread.environmentId ?? ""}:${agent.thread.threadId}`, agent] as const]
          : [],
      ),
    ).values(),
  ];
  const sumKnown = (values: ReadonlyArray<number | null>) =>
    values.some((value) => value !== null)
      ? values.reduce<number>((sum, value) => sum + (value ?? 0), 0)
      : null;
  // Round each part first, so the total matches the rows printed beneath it.
  const roundedCost = (value: number | null) => (value === null ? null : roundCostUsd(value));
  const ownCost = roundedCost(trace.costUsd);
  const totalCost = sumKnown([ownCost, ...delegated.map((agent) => roundedCost(agent.costUsd))]);
  const totalTokens = sumKnown([trace.tokens, ...delegated.map((agent) => agent.tokens)]);
  const quietMs = trace.durationMs - trace.activeMs;
  const allRequests = turns.flatMap((turn) => turn.requests ?? []);
  const avgContext =
    allRequests.length > 0
      ? allRequests.reduce((sum, request) => sum + requestContext(request), 0) / allRequests.length
      : null;

  const summaryParts =
    measure === "time"
      ? timeStack(
          trace.timeParts.filter((entry) => entry.category !== "idle"),
          resolve,
        )
      : usageStack(measure === "tokens" ? trace.usage : trace.costParts, resolve);
  const summaryTotal = summaryParts.reduce((sum, entry) => sum + entry.value, 0);
  const select = (id: string) => setSelectedId((previous) => (previous === id ? null : id));

  const toggleTurn = (id: string) =>
    setOpenTurns(() => {
      const next = new Set(openTurns);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background ps-(--chat-lane-inset-start) pe-(--chat-lane-inset-end)">
      <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto w-full max-w-6xl px-3 py-3">
          {history.hasMoreHistory ? (
            <div className="mb-3 flex items-center gap-3 rounded-lg border border-border/60 px-3 py-2 text-xs text-muted-foreground">
              <p className="min-w-0 flex-1">
                <T>Earlier turns aren't loaded yet, so these totals leave them out.</T>
                {history.error === null ? null : (
                  <span className="ms-1 text-destructive">{history.error}</span>
                )}
              </p>
              <Button
                size="xs"
                variant="outline"
                disabled={loadingAll || history.loading}
                onClick={() => void loadAll()}
              >
                {loadingAll ? <T>Loading…</T> : <T>Load all turns</T>}
              </Button>
            </div>
          ) : null}
          <dl className="mb-4 grid grid-cols-3 gap-px overflow-hidden rounded-lg border border-border/60 bg-border/60 sm:grid-cols-6">
            <Stat
              label={gt`Cost`}
              value={totalCost === null ? "-" : formatUsdPrecise(totalCost, locale)}
            >
              {delegated.length > 0 && totalCost !== null && ownCost !== null
                ? gt`${{ own: formatUsdPrecise(ownCost, locale) }} here`
                : null}
            </Stat>
            <Stat
              label={gt`Tokens`}
              value={totalTokens === null ? "-" : formatTokens(totalTokens)}
            />
            <Stat label={gt`Model requests`} value={String(trace.requestCount)}>
              {avgContext === null ? null : gt`avg ${{ tokens: formatTokens(avgContext) }} context`}
            </Stat>
            <Stat label={gt`Active time`} value={formatDuration(trace.activeMs, resolve)}>
              {quietMs > IDLE_GAP_MS
                ? gt`+${{ quiet: formatDuration(roundQuiet(quietMs), resolve) }} quiet`
                : null}
            </Stat>
            <Stat label={gt`Turns`} value={String(trace.turnCount)} />
            <Stat label={gt`Tool calls`} value={String(trace.stepCount)}>
              {trace.failedCount > 0 ? (
                <span className="text-destructive">{gt`${{ count: trace.failedCount }} failed`}</span>
              ) : null}
            </Stat>
          </dl>

          <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            {measure !== "time" && trace.requestCount > 0 ? (
              <div className="flex items-center gap-2">
                <span className="text-2xs text-muted-foreground">
                  <T>Group by</T>
                </span>
                <ToggleGroup
                  aria-label={gt`Group cost by`}
                  value={[grouping]}
                  onValueChange={(value) => {
                    const next = LEDGER_GROUPINGS.find((entry) => entry.value === value[0]);
                    if (next) setGrouping(next.value);
                  }}
                >
                  {LEDGER_GROUPINGS.map((entry) => (
                    <Toggle key={entry.value} value={entry.value}>
                      {resolve(entry.label)}
                    </Toggle>
                  ))}
                </ToggleGroup>
              </div>
            ) : null}
            <ToggleGroup
              aria-label={gt`Trace measure`}
              className="ms-auto shrink-0"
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
          </div>
          <div className="mb-3 empty:hidden">
            <MeasureNote trace={trace} measure={measure} locale={locale} />
          </div>

          {summaryTotal > 0 ? (
            <section className="mb-5">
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
            </section>
          ) : null}

          {measure === "time" ? null : (
            <LedgerSection
              trace={trace}
              grouping={trace.requestCount > 0 ? grouping : "turn"}
              measure={measure}
              ownCost={ownCost}
              locale={locale}
              resolve={resolve}
            />
          )}

          <AgentsSection
            trace={trace}
            measure={measure}
            formatValue={formatValue}
            environmentId={environmentId}
            resolve={resolve}
          />

          {measure === "time" ? (
            <TimeSinks
              trace={trace}
              selectedId={selectedId}
              onSelect={select}
              threadRef={threadRef}
              measure={measure}
              locale={locale}
              resolve={resolve}
            />
          ) : null}

          <h3 className="mb-1 px-2 text-xs font-medium text-foreground">
            <T>Turns</T>
          </h3>

          <ol className="flex flex-col gap-1">
            {turns.map((turn, index) => {
              const open = openTurns.has(turn.id);
              const steps = stepsByTurn.get(turn.turnId) ?? [];
              const direct = steps.filter((step) => step.parentId === turn.id);
              const axis = foldedAxis(turn, direct);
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
                      "group/turn flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-start text-xs outline-none",
                      "hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      open && "bg-accent/20",
                    )}
                    onClick={() => toggleTurn(turn.id)}
                  >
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
                    <span
                      aria-hidden
                      className="hidden h-1.5 w-24 shrink-0 rounded-xs bg-muted/40 sm:block"
                    >
                      {width > 0 ? (
                        <span
                          className="block h-full min-w-0.5 rounded-xs bg-foreground/35"
                          style={{ width: `${width * 100}%` }}
                        />
                      ) : null}
                    </span>
                    <TurnMetrics
                      turn={turn}
                      measure={measure}
                      columns={columns}
                      formatValue={formatValue}
                    />
                  </button>
                  {open ? (
                    <TurnWaterfall
                      turn={turn}
                      steps={direct}
                      axis={axis}
                      selectedId={selectedId}
                      onSelect={select}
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

function Stat({
  label,
  value,
  children,
}: {
  readonly label: string;
  readonly value: string;
  readonly children?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 bg-background px-3 py-2">
      <dt className="truncate text-3xs font-medium tracking-wide text-muted-foreground uppercase">
        {label}
      </dt>
      <dd className="truncate text-sm font-semibold text-foreground tabular-nums">{value}</dd>
      <dd className="h-3.5 truncate text-3xs text-muted-foreground tabular-nums">{children}</dd>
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
  const gt = useGT();
  if (measure === "time") {
    return (
      <p className="min-w-0 text-2xs text-muted-foreground">
        {gt`Active time leaves out stretches of ${{ minutes: IDLE_GAP_MS / 60_000 }}+ minutes with nothing running.`}
      </p>
    );
  }
  if (measure === "tokens" && trace.tokens === null) {
    return (
      <p className="min-w-0 text-2xs text-muted-foreground">
        {trace.live ? (
          <T>Token usage appears as each model request finishes.</T>
        ) : (
          <T>This provider doesn't report token usage for its turns.</T>
        )}
      </p>
    );
  }
  if (measure !== "cost") return null;
  if (trace.costUsd === null && trace.reportedCost !== null) {
    return (
      <p className="min-w-0 text-2xs text-muted-foreground">
        <T>
          The provider reports one total for the conversation. Set a price for this model on the
          Usage page to see each turn.
        </T>{" "}
        <span className="font-medium text-foreground tabular-nums">
          {trace.reportedCost.currency === "USD"
            ? formatUsdPrecise(trace.reportedCost.amount, locale)
            : `${trace.reportedCost.amount.toFixed(2)} ${trace.reportedCost.currency}`}
        </span>
      </p>
    );
  }
  if (trace.unpricedTokens > 0) {
    return (
      <p className="min-w-0 text-2xs text-muted-foreground">
        {gt`${{ tokens: formatTokens(trace.unpricedTokens) }} tokens have no known price and are left out of cost. Set one on the Usage page.`}
      </p>
    );
  }
  if (trace.costUsd !== null) return null;
  return (
    <p className="min-w-0 text-2xs text-muted-foreground">
      <T>This provider doesn't report token usage for its turns.</T>
    </p>
  );
}

/** Ranks what the model was doing when it spent, so the costliest pattern leads. */
function LedgerSection({
  trace,
  grouping,
  measure,
  ownCost,
  locale,
  resolve,
}: {
  readonly trace: ThreadTrace;
  readonly grouping: LedgerGrouping;
  readonly measure: "tokens" | "cost";
  readonly ownCost: number | null;
  readonly locale: string;
  readonly resolve: MessageResolver;
}) {
  const gt = useGT();
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [showAllGroups, setShowAllGroups] = useState(false);
  const [showAllEntries, setShowAllEntries] = useState(false);
  const groups = costLedger(trace.rows, grouping, measure);
  if (groups.length === 0) return null;
  const total = groups.reduce((sum, group) => sum + ledgerValue(group, measure), 0);
  const biggest = Math.max(0, ...groups.map((group) => ledgerValue(group, measure)));
  const shown = showAllGroups ? groups : groups.slice(0, LEDGER_PAGE);
  const format = (value: number | null) =>
    value === null
      ? null
      : measure === "cost"
        ? formatUsdPrecise(value, locale)
        : formatTokens(Math.round(value));
  const answerLabel = gt`Answer, no tool`;
  const unattributedLabel = gt`Not reported per request`;
  const mono = grouping === "tool" || grouping === "request";
  const grid =
    "grid w-full grid-cols-[minmax(0,1fr)_4.5rem_2.5rem] items-center gap-x-3 sm:grid-cols-[minmax(0,1fr)_4rem_5rem_8rem_4.5rem_2.5rem]";
  const hidden = "hidden sm:block";
  return (
    <section className="mb-5">
      <h3 className="mb-1 flex flex-wrap items-baseline justify-between gap-x-3 px-2 text-xs font-medium text-foreground">
        <span>
          <T>This thread</T>
          {measure === "cost" && ownCost !== null ? (
            <span className="ms-1.5 text-muted-foreground tabular-nums">
              {formatUsdPrecise(ownCost, locale)}
            </span>
          ) : null}
        </span>
        {trace.agents.some((agent) => agent.delegated) ? (
          <span className="text-2xs font-normal text-muted-foreground">
            <T>Sub-agents with their own thread are counted under Who spent it.</T>
          </span>
        ) : null}
      </h3>
      <div
        className={cn(
          grid,
          "px-2 pt-1 pb-1 text-3xs font-medium tracking-wide text-muted-foreground uppercase",
        )}
      >
        <span className="truncate">
          <T>What the model was doing</T>
        </span>
        <span className={cn(hidden, "text-end")}>
          <T>Requests</T>
        </span>
        <span className={cn(hidden, "text-end")}>
          <T>Avg context</T>
        </span>
        <span className={hidden}>
          <T>Billing split</T>
        </span>
        <span className="text-end">{measure === "cost" ? <T>Cost</T> : <T>Tokens</T>}</span>
        <span className="text-end">{resolve(SHARE_LABEL)}</span>
      </div>
      <ul className="flex flex-col">
        {shown.map((group) => {
          const value = ledgerValue(group, measure);
          const open = openKey === group.key;
          const expandable = group.entries.length > 0;
          const entries = showAllEntries ? group.entries : group.entries.slice(0, LEDGER_TOP);
          const label = group.unattributed
            ? unattributedLabel
            : grouping === "request"
              ? `${group.entries[0]?.turnIndex ?? ""} · ${group.label ?? answerLabel}`
              : (group.label ?? answerLabel);
          return (
            <li key={group.key}>
              <button
                type="button"
                aria-expanded={expandable ? open : undefined}
                disabled={!expandable}
                className={cn(
                  grid,
                  "min-h-8 rounded-sm px-2 py-1 text-start text-xs outline-none",
                  "enabled:hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  open && "bg-accent/20",
                )}
                onClick={() => {
                  setOpenKey(open ? null : group.key);
                  setShowAllEntries(false);
                }}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <ChevronRightIcon
                    aria-hidden
                    className={cn(
                      "size-3.5 shrink-0 text-muted-foreground/70",
                      open && "rotate-90",
                      !expandable && "invisible",
                    )}
                  />
                  <span
                    className={cn(
                      "min-w-0 truncate font-medium text-foreground",
                      mono && group.label !== null && !group.unattributed && "font-mono",
                    )}
                  >
                    {label}
                  </span>
                </span>
                <span className={cn(hidden, "text-end text-2xs text-foreground/85 tabular-nums")}>
                  {group.requestCount > 0 ? group.requestCount : "-"}
                </span>
                <span className={cn(hidden, "text-end text-2xs text-foreground/85 tabular-nums")}>
                  {group.avgContext === null ? "-" : formatTokens(Math.round(group.avgContext))}
                </span>
                <span className={cn(hidden, "h-2")}>
                  {biggest > 0 && value > 0 ? (
                    <StackedBar
                      parts={usageStack(
                        measure === "cost" ? group.costParts : group.usage,
                        resolve,
                      )}
                      className="h-2"
                    />
                  ) : null}
                </span>
                <span
                  className={cn(
                    "text-end text-2xs font-medium tabular-nums",
                    measure === "cost" && group.costUsd === null
                      ? "text-muted-foreground/70"
                      : "text-foreground",
                  )}
                >
                  {measure === "cost" && group.costUsd === null ? <T>Unpriced</T> : format(value)}
                </span>
                <span className="text-end text-2xs text-muted-foreground tabular-nums">
                  {total > 0 ? formatPercent(value / total, 0) : "-"}
                </span>
              </button>
              {open ? (
                <div className="mb-2 ms-6 border-s border-border/60 py-1 ps-3 text-2xs">
                  <p className="pb-1 text-3xs text-muted-foreground">
                    {gt`Most expensive of ${{ count: group.entries.length }} requests`}
                  </p>
                  <div className="grid grid-cols-[minmax(0,1fr)_4.5rem] sm:grid-cols-[minmax(0,1fr)_4.5rem_4.5rem_4.5rem] gap-x-3 pb-0.5 text-3xs font-medium tracking-wide text-muted-foreground uppercase">
                    <span>
                      <T>Turn</T>
                    </span>
                    <span className="hidden text-end sm:block">
                      <T>Context</T>
                    </span>
                    <span className="hidden text-end sm:block">
                      <T>Output</T>
                    </span>
                    <span className="text-end">
                      {measure === "cost" ? <T>Cost</T> : <T>Tokens</T>}
                    </span>
                  </div>
                  <ol className="flex flex-col">
                    {entries.map((entry) => {
                      const tools = entry.request.tools;
                      const detail = [
                        grouping === "model" || grouping === "request" ? null : entry.request.model,
                        grouping !== "tool" && tools.length > 0 ? tools.join(", ") : null,
                      ].filter((part) => part !== null);
                      const own =
                        measure === "cost"
                          ? entry.request.costUsd === null
                            ? null
                            : entry.request.costUsd * entry.weight
                          : entry.request.tokens * entry.weight;
                      return (
                        <li
                          key={entry.request.id}
                          className="grid grid-cols-[minmax(0,1fr)_4.5rem] sm:grid-cols-[minmax(0,1fr)_4.5rem_4.5rem_4.5rem] items-baseline gap-x-3 py-0.5 tabular-nums"
                        >
                          <span className="min-w-0 truncate text-foreground/85">
                            {`${entry.turnIndex} · ${entry.turnLabel}`}
                            {detail.length > 0 ? (
                              <span className="text-muted-foreground/70">
                                {` · ${detail.join(" · ")}`}
                              </span>
                            ) : null}
                          </span>
                          <span className="hidden text-end text-muted-foreground sm:block">
                            {formatTokens(requestContext(entry.request))}
                          </span>
                          <span className="hidden text-end text-muted-foreground sm:block">
                            {formatTokens(entry.request.usage.output)}
                          </span>
                          {entry.weight < 1 ? (
                            <Tooltip>
                              <TooltipTrigger
                                render={
                                  <span className="text-end text-foreground/85 underline decoration-dotted underline-offset-2" />
                                }
                              >
                                {own === null ? <T>Unpriced</T> : format(own)}
                              </TooltipTrigger>
                              <TooltipPopup side="top">
                                <T>Share of a request that also called other tools</T>
                              </TooltipPopup>
                            </Tooltip>
                          ) : (
                            <span className="text-end text-foreground/85">
                              {own === null ? <T>Unpriced</T> : format(own)}
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                  {entries.length < group.entries.length ? (
                    <button
                      type="button"
                      className="rounded-sm pt-0.5 text-2xs text-muted-foreground hover:text-foreground"
                      onClick={() => setShowAllEntries(true)}
                    >
                      {gt`Show all ${{ count: group.entries.length }}`}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {shown.length < groups.length ? (
        <button
          type="button"
          className="rounded-sm px-2 pt-1 text-2xs text-muted-foreground hover:text-foreground"
          onClick={() => setShowAllGroups(true)}
        >
          {gt`Show all ${{ count: groups.length }}`}
        </button>
      ) : null}
      <p className="px-2 pt-1 text-3xs text-muted-foreground">
        {grouping === "tool" ? (
          <T>A request is billed to the tools it called, split by call when it called several.</T>
        ) : null}{" "}
        {trace.unpricedTokens > 0
          ? gt`${{ tokens: formatTokens(trace.unpricedTokens) }} tokens have no known price and are left out of cost.`
          : null}
      </p>
    </section>
  );
}

function AgentsSection({
  trace,
  measure,
  formatValue,
  environmentId,
  resolve,
}: {
  readonly trace: ThreadTrace;
  readonly measure: TraceMeasure;
  readonly formatValue: (value: number | null, which: TraceMeasure) => string | null;
  readonly environmentId: EnvironmentId;
  readonly resolve: MessageResolver;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const [openId, setOpenId] = useState<string | null>(null);
  if (trace.agents.length === 0) return null;
  const pick = (time: number | null, tokens: number | null, cost: number | null) =>
    measure === "time" ? time : measure === "tokens" ? tokens : cost;
  const own = pick(trace.activeMs, trace.tokens, trace.costUsd);
  const agents = trace.agents
    .map((agent) => ({ agent, value: pick(agent.activeMs, agent.tokens, agent.costUsd) }))
    .sort((left, right) => (right.value ?? -1) - (left.value ?? -1));
  const biggest = Math.max(own ?? 0, ...agents.map((entry) => entry.value ?? 0));
  const rowClass =
    "grid min-h-9 w-full grid-cols-[minmax(0,1fr)_6rem_4.5rem] items-center gap-x-3 rounded-sm px-2 py-1 text-start text-xs outline-none";
  const bar = (value: number | null, tone: string) => (
    <span aria-hidden className="h-2 rounded-xs bg-muted/40">
      {value !== null && biggest > 0 ? (
        <span
          className={cn("block h-full min-w-0.5 rounded-xs", tone)}
          style={{ width: `${(value / biggest) * 100}%` }}
        />
      ) : null}
    </span>
  );
  return (
    <section className="mb-5">
      <h3 className="mb-1 px-2 text-xs font-medium text-foreground">
        <T>Who spent it</T>
      </h3>
      <ul className="flex flex-col">
        <li className={rowClass}>
          <span className="flex min-w-0 flex-col">
            <span className="truncate font-medium text-foreground">
              <T>This thread</T>
            </span>
            <span className="truncate text-3xs text-muted-foreground">
              {gt`${{ count: trace.turnCount }} turns, including sub-agents that run inside it`}
            </span>
          </span>
          {bar(own, CATEGORY_STYLES.model.tone)}
          <span className="text-end text-2xs font-medium text-foreground tabular-nums">
            {formatValue(own, measure) ?? "-"}
          </span>
        </li>
        {agents.map(({ agent, value }) => {
          const open = openId === agent.id;
          const failed = isFailedStatus(agent.status);
          const meta = [
            agent.model,
            agent.delegated ? gt`own thread` : gt`inside this thread`,
            agent.stepCount > 0 ? gt`${{ count: agent.stepCount }} tool calls` : null,
          ].filter((entry) => entry !== null);
          return (
            <li key={agent.id}>
              <button
                type="button"
                aria-expanded={open}
                className={cn(
                  rowClass,
                  "hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  open && "bg-accent/20",
                )}
                onClick={() => setOpenId(open ? null : agent.id)}
              >
                <span className="flex min-w-0 flex-col">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span
                      aria-hidden
                      className={cn(
                        "size-2 shrink-0 rounded-full",
                        failed ? "bg-destructive" : CATEGORY_STYLES.subagent.tone,
                      )}
                    />
                    <span className="min-w-0 truncate font-medium text-foreground">
                      {agent.label}
                    </span>
                    {agent.live || failed ? (
                      <span
                        className={cn(
                          "shrink-0 rounded-full px-1.5 text-3xs font-medium",
                          failed
                            ? "bg-destructive/10 text-destructive"
                            : "bg-muted text-muted-foreground",
                        )}
                      >
                        {statusLabel(agent.status, resolve)}
                      </span>
                    ) : null}
                  </span>
                  <span className="truncate ps-3.5 text-3xs text-muted-foreground">
                    {meta.join(" · ")}
                  </span>
                </span>
                {bar(value, failed ? "bg-destructive" : CATEGORY_STYLES.subagent.tone)}
                <span className="text-end text-2xs font-medium text-foreground tabular-nums">
                  {formatValue(value, measure) ?? "-"}
                </span>
              </button>
              {open ? (
                <div className="mb-2 ms-4 flex flex-col gap-2 border-s border-border/60 py-1 ps-3 text-2xs">
                  {agent.task ? <p className="text-foreground/85">{agent.task}</p> : null}
                  <p className="flex flex-wrap gap-x-3 text-muted-foreground tabular-nums">
                    <span>{formatValue(agent.activeMs, "time") ?? "-"}</span>
                    <span>
                      {agent.tokens === null
                        ? "-"
                        : gt`${{ tokens: formatTokens(agent.tokens) }} tokens`}
                    </span>
                    <span>
                      {formatValue(agent.costUsd, "cost") ??
                        (agent.delegated ? "-" : gt`cost counted in this thread`)}
                    </span>
                  </p>
                  {agent.sinks.length > 0 ? (
                    <ul className="flex flex-col gap-0.5">
                      {agent.sinks.slice(0, AGENT_SINKS).map((sink) => (
                        <li
                          key={sink.key}
                          className="grid grid-cols-[minmax(0,1fr)_4.5rem] items-center gap-x-3"
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span
                              aria-hidden
                              className={cn(
                                "size-2 shrink-0 rounded-xs",
                                CATEGORY_STYLES[sink.category].tone,
                              )}
                            />
                            <span
                              className={cn(
                                "min-w-0 truncate text-foreground/85",
                                sink.category === "command" && "font-mono",
                              )}
                            >
                              {sink.label}
                            </span>
                            {sink.count > 1 ? (
                              <span className="shrink-0 text-muted-foreground tabular-nums">
                                ×{sink.count}
                              </span>
                            ) : null}
                          </span>
                          <span className="text-end text-muted-foreground tabular-nums">
                            {formatDuration(sink.totalMs, resolve)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {agent.thread && agent.delegated ? (
                    <button
                      type="button"
                      className="self-start rounded-sm text-2xs font-medium text-primary hover:underline"
                      onClick={() => {
                        const thread = agent.thread;
                        if (thread === null) return;
                        void navigate({
                          to: "/$environmentId/$threadId",
                          params: buildThreadRouteParams(
                            scopeThreadRef(
                              (thread.environmentId as EnvironmentId | null) ?? environmentId,
                              thread.threadId as ThreadId,
                            ),
                          ),
                        });
                      }}
                    >
                      <T>Open its thread</T>
                    </button>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function TurnMetrics({
  turn,
  measure,
  columns,
  formatValue,
}: {
  readonly turn: TraceRow;
  readonly measure: TraceMeasure;
  readonly columns: readonly TraceMeasure[];
  readonly formatValue: (value: number | null, which: TraceMeasure) => string | null;
}) {
  return (
    <span className="flex shrink-0 items-center gap-3 text-2xs tabular-nums">
      {columns
        .map((which) => [which, measureValue(turn, which)] as const)
        .map(([which, value]) => (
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

function Breaks({ axis }: { readonly axis: FoldedAxis | null }) {
  return axis?.breaks.map((cut) => (
    <span
      key={`${cut.at}-${cut.ms}`}
      aria-hidden
      className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-background"
      style={{ left: `${cut.at * 100}%` }}
    />
  ));
}

/** One row per model call; its input is the whole context at that moment, so loops add up fast. */
function RequestList({
  turn,
  locale,
  resolve,
}: {
  readonly turn: TraceRow;
  readonly locale: string;
  readonly resolve: MessageResolver;
}) {
  const gt = useGT();
  const [showAll, setShowAll] = useState(false);
  const requests = turn.requests;
  if (requests === null || requests.length === 0) return null;
  const total = requests.reduce((sum, request) => sum + request.tokens, 0);
  const shown = showAll ? requests : requests.slice(0, REQUEST_PAGE);
  return (
    <div className="mb-2">
      <div className="flex items-baseline justify-between gap-2 px-1 pb-0.5 text-3xs text-muted-foreground/70 tabular-nums">
        <span>
          <T>Model requests</T>
        </span>
        <span>{gt`${{ count: requests.length }} · ${{ tokens: formatTokens(total) }} tokens`}</span>
      </div>
      <ol className="flex flex-col">
        {shown.map((request, index) => {
          const offset =
            request.atMs === null || turn.startedAtMs === null
              ? null
              : request.atMs - turn.startedAtMs;
          const split = [
            gt`input ${{ tokens: formatTokens(request.usage.freshInput) }}`,
            request.usage.cacheRead > 0
              ? gt`cache ${{ tokens: formatTokens(request.usage.cacheRead) }}`
              : null,
            request.usage.cacheWrite > 0
              ? gt`write ${{ tokens: formatTokens(request.usage.cacheWrite) }}`
              : null,
            gt`output ${{ tokens: formatTokens(request.usage.output) }}`,
          ].filter((part) => part !== null);
          return (
            <li key={request.id} className="rounded-sm px-1 py-0.5 text-2xs hover:bg-accent/20">
              <div className="flex min-w-0 items-center gap-2 tabular-nums">
                <span className="w-5 shrink-0 text-end text-muted-foreground/60">{index + 1}</span>
                <span className="w-10 shrink-0 text-end text-muted-foreground/60">
                  {offset === null ? "" : `+${formatDuration(Math.max(0, offset), resolve)}`}
                </span>
                <span className="w-14 shrink-0 text-end text-foreground/85">
                  {formatTokens(request.tokens)}
                </span>
                <span
                  className={cn(
                    "w-16 shrink-0 text-end",
                    request.costUsd === null ? "text-muted-foreground/60" : "text-foreground/85",
                  )}
                >
                  {request.costUsd === null ? (
                    <T>Unpriced</T>
                  ) : (
                    formatUsdPrecise(request.costUsd, locale)
                  )}
                </span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground/60">
                  {request.model}
                  {request.tools.length > 0 ? ` · ${request.tools.join(", ")}` : ""}
                </span>
              </div>
              <div className="truncate ps-15 text-3xs text-muted-foreground/60 tabular-nums">
                {split.join(" · ")}
              </div>
            </li>
          );
        })}
      </ol>
      {shown.length < requests.length ? (
        <button
          type="button"
          className="rounded-sm px-1 pt-0.5 text-2xs text-muted-foreground hover:text-foreground"
          onClick={() => setShowAll(true)}
        >
          {gt`Show all ${{ count: requests.length }}`}
        </button>
      ) : null}
    </div>
  );
}

function TurnWaterfall({
  turn,
  steps,
  axis,
  selectedId,
  onSelect,
  threadRef,
  measure,
  locale,
  resolve,
}: {
  readonly turn: TraceRow;
  readonly steps: readonly TraceRow[];
  readonly axis: FoldedAxis | null;
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  readonly threadRef: ScopedThreadRef | null;
  readonly measure: TraceMeasure;
  readonly locale: string;
  readonly resolve: MessageResolver;
}) {
  const gt = useGT();
  const [everything, setEverything] = useState(false);
  const [openLane, setOpenLane] = useState<string | null>(null);
  if (steps.length === 0 || axis === null) {
    return (
      <div className="mb-2 ms-6 border-s border-border/60 ps-2 pt-1">
        <RequestList turn={turn} locale={locale} resolve={resolve} />
        <p className="px-1 pb-1 text-2xs text-muted-foreground/70">
          <T>No steps recorded for this turn.</T>
        </p>
      </div>
    );
  }
  const { lanes, minor } = turnLanes(steps, axis, everything);
  const quietMs = axis.breaks.reduce((sum, cut) => sum + cut.ms, 0);
  const laneClass =
    "grid h-6 w-full grid-cols-[minmax(0,2fr)_minmax(0,3fr)_4.5rem] items-center gap-x-3 rounded-sm px-1 text-start text-2xs outline-none";
  return (
    <div className="mb-2 ms-6 border-s border-border/60 ps-2 pt-1">
      <RequestList turn={turn} locale={locale} resolve={resolve} />
      <div className={cn(laneClass, "h-5 text-3xs text-muted-foreground/70 tabular-nums")}>
        <span>{gt`${{ count: steps.length }} steps in ${{ kinds: everything ? lanes.length : lanes.length + minor.length }} kinds`}</span>
        <span className="flex justify-between">
          <span>0</span>
          {quietMs > 0 ? (
            <span>{gt`${{ quiet: formatDuration(roundQuiet(quietMs), resolve) }} quiet folded`}</span>
          ) : null}
          <span>{formatDuration(axis.totalMs, resolve)}</span>
        </span>
        <span />
      </div>
      {lanes.map((lane) => {
        const open = openLane === lane.sink.key;
        return (
          <div key={lane.sink.key}>
            <button
              type="button"
              aria-expanded={open}
              className={cn(
                laneClass,
                "hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                open && "bg-accent/20",
              )}
              onClick={() => setOpenLane(open ? null : lane.sink.key)}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <span
                  aria-hidden
                  className={cn(
                    "size-2 shrink-0 rounded-xs",
                    CATEGORY_STYLES[lane.sink.category].tone,
                  )}
                />
                <span
                  className={cn(
                    "min-w-0 truncate text-foreground/85",
                    lane.sink.category === "command" && "font-mono",
                  )}
                >
                  {lane.sink.label}
                </span>
                {lane.sink.count > 1 ? (
                  <span className="shrink-0 text-muted-foreground tabular-nums">
                    ×{lane.sink.count}
                  </span>
                ) : null}
              </span>
              <span aria-hidden className="relative h-3 overflow-hidden rounded-xs bg-muted/40">
                {lane.marks.map((mark) => (
                  <span
                    key={mark.rowId}
                    className={cn(
                      "absolute inset-y-0 min-w-0.5 rounded-xs",
                      mark.failed ? "bg-destructive" : CATEGORY_STYLES[lane.sink.category].tone,
                    )}
                    style={{ left: `${mark.start * 100}%`, width: `${mark.size * 100}%` }}
                  />
                ))}
                <Breaks axis={axis} />
              </span>
              <span className="text-end whitespace-nowrap text-muted-foreground tabular-nums">
                {formatDuration(lane.sink.totalMs, resolve)}
              </span>
            </button>
            {open ? (
              <div className="mb-1 ms-3 border-s border-border/60 ps-2">
                <StepList
                  steps={lane.sink.steps.slice(0, SINK_STEPS)}
                  maxMs={lane.sink.steps[0]?.durationMs ?? 0}
                  selectedId={selectedId}
                  onSelect={onSelect}
                  threadRef={threadRef}
                  measure={measure}
                  locale={locale}
                  resolve={resolve}
                />
                {lane.sink.steps.length > SINK_STEPS ? (
                  <p className="px-1 pt-1 text-3xs text-muted-foreground/70">
                    {gt`Slowest ${{ shown: SINK_STEPS }} of ${{ count: lane.sink.steps.length }}`}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
      {minor.length > 0 ? (
        <button
          type="button"
          className="mt-1 rounded-sm px-1 text-2xs text-muted-foreground hover:text-foreground"
          onClick={() => setEverything(!everything)}
        >
          {everything
            ? gt`Show less`
            : gt`${{ count: minor.length }} more kinds, ${{
                time: formatDuration(
                  minor.reduce((sum, sink) => sum + sink.totalMs, 0),
                  resolve,
                ),
              }}`}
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
  const gapSink = (category: "model", label: string) => ({
    key: category,
    label,
    category,
    count: 0,
    failed: 0,
    totalMs: trace.timeParts.find((entry) => entry.category === category)?.ms ?? 0,
    steps: [],
  });
  const sinks = [
    // "Who spent it" already ranks sub-agents.
    ...traceSinks(trace.rows).filter(
      (sink) => trace.agents.length === 0 || sink.category !== "subagent",
    ),
    gapSink("model", gt`Model, between steps`),
  ]
    .filter((sink) => sink.totalMs > 0)
    .sort((left, right) => right.totalMs - left.totalMs);
  // Parallel steps overlap, so shares are of the summed sinks rather than wall-clock time.
  const total = sinks.reduce((sum, sink) => sum + sink.totalMs, 0);
  if (sinks.length === 0 || !(total > 0)) return null;
  const biggest = sinks[0]?.totalMs ?? 0;
  const sinkRowClass =
    "grid h-7 w-full grid-cols-[minmax(0,3fr)_minmax(0,2fr)_5rem_2.5rem] items-center gap-x-3 rounded-sm px-2 text-start text-xs outline-none";
  const shown = showAll ? sinks : majorSinks(sinks).slice(0, SINK_PAGE);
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
      {showAll || shown.length < sinks.length ? (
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
          : formatUsdPrecise(row.costUsd, locale)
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

// Quiet time is a rough scale; whole hours (or minutes) avoid "95h 53m 0s".
function roundQuiet(ms: number): number {
  const unit = ms >= 3_600_000 ? 3_600_000 : 60_000;
  return Math.round(ms / unit) * unit;
}
