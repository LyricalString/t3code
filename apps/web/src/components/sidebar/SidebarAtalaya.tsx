import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  atalayaExtension,
  atalayaJobThread,
  atalayaSplitOptions,
} from "@t3tools/client-runtime/atalaya";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  AtalayaCapacity,
  AtalayaMachine,
  AtalayaOrderInput,
  AtalayaSetupStep,
  AtalayaSplit,
} from "@t3tools/contracts/atalaya";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Link } from "@tanstack/react-router";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon } from "lucide-react";
import { memo, useContext, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useFormattingLocale } from "../../i18n/I18nProvider";
import { cn } from "../../lib/utils";
import { useIsClientHostEnvironment } from "../../state/clientHostEnvironment";
import { useQuietThreadShells } from "../../state/entities";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatShortTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "../ui/sidebar";

type GT = ReturnType<typeof useGT>;

const ATALAYA_URL = "http://atalaya.localhost";

const capacityQuery = (environmentId: EnvironmentId) =>
  serverEnvironment.atalayaCapacity({ environmentId, input: {} });

/** The first connected machine that has an Atalaya. */
const atalayaAtom = Atom.make((get) => {
  for (const [environmentId, { connection }] of get(environmentPresentations.presentationsAtom)) {
    if (connection.phase !== "connected") continue;
    const result = get(capacityQuery(environmentId));
    if (result._tag === "Success" && result.value !== null)
      return { environmentId, capacity: result.value };
  }
  return null;
}).pipe(Atom.withLabel("sidebar:atalaya"));

export const SidebarAtalaya = memo(function SidebarAtalaya() {
  const atalaya = useAtomValue(atalayaAtom);
  if (atalaya === null) return null;
  return <SidebarAtalayaRow {...atalaya} />;
});

function SidebarAtalayaRow(props: {
  readonly environmentId: EnvironmentId;
  readonly capacity: AtalayaCapacity;
}) {
  const { capacity } = props;
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const queue = capacity.ciQueue ?? 0;
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger render={<SidebarMenuButton type="button" size="sm" />}>
            {capacity.totalVcpus > 0 ? (
              <span className="w-14 shrink-0">
                <SplitBar ciVcpus={capacity.ciVcpus} vcpus={capacity.totalVcpus} />
              </span>
            ) : null}
            <span className="min-w-0 truncate text-sidebar-foreground tabular-nums">
              {rowLabel(gt, capacity)}
            </span>
            {queue > 0 ? (
              <span className="ms-auto shrink-0 text-warning-foreground tabular-nums">
                {gt({ context: "CI jobs waiting in line" })`${{ count: queue }} queued`}
              </span>
            ) : null}
          </PopoverTrigger>
          <PopoverPopup side="top" align="start" width="md">
            <AtalayaDetails {...props} onClose={() => setOpen(false)} />
          </PopoverPopup>
        </Popover>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function rowLabel(gt: GT, capacity: AtalayaCapacity): string {
  switch (capacity.state) {
    case "off":
      return gt`Checks run on the Mac`;
    case "searching":
      return gt`Looking for a machine`;
    case "preparing":
      return gt`Preparing the machine`;
    case "unsupervised":
      return gt`Machine without supervisor`;
    case "ready":
      return gt`CI ${{ ci: capacity.ciVcpus }} · Local ${{ local: capacity.totalVcpus - capacity.ciVcpus }}`;
  }
}

function SplitBar(props: {
  readonly ciVcpus: number;
  readonly vcpus: number;
  readonly labelled?: boolean;
}) {
  const gt = useGT();
  const { ciVcpus, vcpus } = props;
  const local = vcpus - ciVcpus;
  const part = cn(
    "min-w-0 truncate",
    props.labelled ? "h-5 px-1.5 text-2xs leading-5 font-semibold text-black" : "h-1.5",
  );
  return (
    <span className="flex gap-0.5 overflow-hidden rounded-sm tabular-nums">
      {ciVcpus > 0 ? (
        <span className={cn(part, "bg-success")} style={{ flex: ciVcpus }}>
          {props.labelled ? gt`CI ${{ ci: ciVcpus }}` : null}
        </span>
      ) : null}
      {local > 0 ? (
        <span className={cn(part, "bg-warning")} style={{ flex: local }}>
          {props.labelled ? gt`Local ${{ local }}` : null}
        </span>
      ) : null}
    </span>
  );
}

/** One machine: its split when it takes work, otherwise how far its setup is. */
function MachineRow(props: { readonly machine: AtalayaMachine; readonly now: number }) {
  const { machine, now } = props;
  const { setup } = machine;
  const gt = useGT();
  return (
    <li className="col-span-2 grid grid-cols-subgrid items-center gap-y-1">
      <span className={machine.ready ? "text-foreground" : undefined}>
        {gt`${{ count: machine.vcpus }} vCPU`}
      </span>
      {machine.ready ? (
        <SplitBar ciVcpus={machine.ciVcpus} vcpus={machine.vcpus} labelled />
      ) : setup === null ? (
        <span className="text-warning-foreground">{gt`Not responding`}</span>
      ) : (
        <>
          <span aria-hidden className="flex gap-0.5">
            {Array.from({ length: setup.steps }, (_, index) => (
              <span
                key={index}
                className={cn(
                  "h-1 flex-1 rounded-full",
                  index + 1 < setup.step
                    ? "bg-muted-foreground"
                    : index + 1 === setup.step
                      ? "bg-warning"
                      : "bg-foreground/10",
                )}
              />
            ))}
          </span>
          <span className="col-start-2 flex justify-between gap-3">
            <span>{setupLabel(gt, setup.kind)}</span>
            {setup.startedAt === null ? null : (
              <span className="shrink-0">
                {gt({
                  context: "how long a job has run",
                })`${{ minutes: Math.max(0, Math.floor((now - setup.startedAt) / 60_000)) }} min`}
              </span>
            )}
          </span>
        </>
      )}
    </li>
  );
}

function setupLabel(gt: GT, kind: AtalayaSetupStep | null): string {
  switch (kind) {
    case "boot":
      return gt`Starting the machine`;
    case "docker":
      return gt`Installing Docker`;
    case "tools":
      return gt`Installing Node and Bun`;
    case "browser":
      return gt`Installing the browser`;
    case "database":
      return gt`Preparing SQL Server`;
    case null:
      return gt`Preparing the machine`;
  }
}

function AtalayaDetails(props: {
  readonly environmentId: EnvironmentId;
  readonly capacity: AtalayaCapacity;
  readonly onClose: () => void;
}) {
  const { environmentId, capacity } = props;
  const gt = useGT();
  const locale = useFormattingLocale();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const onHost = useIsClientHostEnvironment(environmentId);
  const clock = (epochMs: number) =>
    formatShortTimestamp(new Date(epochMs).toISOString(), timestampFormat);
  const euros = (amount: number) =>
    new Intl.NumberFormat(locale, { style: "currency", currency: "EUR" }).format(amount);
  const resourceLabels = {
    cpu: gt({ context: "machine load row label" })`CPU`,
    memory: gt({ context: "machine load row label" })`Memory`,
    disk: gt({ context: "machine load row label" })`Disk`,
  };
  return (
    <div className="flex flex-col gap-3 text-xs text-muted-foreground tabular-nums">
      <div className="flex items-baseline justify-between gap-3">
        <PopoverTitle>
          <span className="text-foreground">
            {capacity.totalVcpus > 0
              ? // Without the machine list the total may include one still being set up.
                capacity.machines.length > 0
                ? gt`${{ count: capacity.totalVcpus }} vCPU ready`
                : gt`${{ count: capacity.totalVcpus }} vCPU`
              : rowLabel(gt, capacity)}
          </span>
        </PopoverTitle>
        {capacity.endsAt === null ? null : (
          <span className="shrink-0">{gt({
            context: "time the rental ends",
          })`until ${{ time: clock(capacity.endsAt) }}`}</span>
        )}
      </div>
      {capacity.machines.length > 1 || capacity.machines.some((machine) => !machine.ready) ? (
        <ul className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2.5">
          {capacity.machines.map((machine, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- machines have no id here
            <MachineRow key={index} machine={machine} now={now} />
          ))}
        </ul>
      ) : capacity.totalVcpus > 0 ? (
        <SplitBar ciVcpus={capacity.ciVcpus} vcpus={capacity.totalVcpus} labelled />
      ) : null}
      {capacity.resources.length > 0 ? (
        <div className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-1.5">
          {capacity.resources.map(({ kind, percent, high }) => (
            <div key={kind} className="col-span-3 grid grid-cols-subgrid items-center">
              <span>{resourceLabels[kind]}</span>
              <span className="h-1 overflow-hidden rounded-full bg-foreground/10">
                <span
                  className={cn("block h-full", high ? "bg-warning" : "bg-muted-foreground")}
                  style={{ width: `${percent}%` }}
                />
              </span>
              <span className={cn("text-end", high && "text-warning-foreground")}>
                {`${percent}%`}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      <dl className="flex flex-col gap-1">
        <div className="flex justify-between gap-3">
          <dt className="font-medium text-foreground">
            <T>CI queue</T>
          </dt>
          <dd className={capacity.ciQueue ? "text-warning-foreground" : undefined}>
            {capacity.ciQueue === null
              ? gt`Unknown`
              : capacity.ciQueue === 0
                ? gt({ context: "no CI jobs waiting" })`Empty`
                : gt({ context: "CI jobs waiting in line" })`${{ count: capacity.ciQueue }} queued`}
          </dd>
        </div>
      </dl>
      <AtalayaJobs
        environmentId={environmentId}
        jobs={capacity.jobs}
        now={now}
        onClose={props.onClose}
      />
      <AtalayaActions
        environmentId={environmentId}
        capacity={capacity}
        now={now}
        clock={clock}
        euros={euros}
      />
      {capacity.eurPerHour || onHost ? (
        <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-2">
          <span>
            {capacity.eurPerHour ? gt`${{ price: euros(capacity.eurPerHour) }}/h incl. VAT` : null}
          </span>
          {onHost ? (
            <a
              className="inline-flex items-center gap-1 rounded-sm font-medium text-foreground outline-hidden ring-ring hover:underline focus-visible:ring-2 focus-visible:ring-inset"
              href={ATALAYA_URL}
              target="_blank"
              rel="noreferrer"
            >
              <T>Open Atalaya</T>
              <ArrowUpRightIcon aria-hidden className="size-3.5" />
            </a>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function AtalayaJobs(props: {
  readonly environmentId: EnvironmentId;
  readonly jobs: AtalayaCapacity["jobs"];
  readonly now: number;
  readonly onClose: () => void;
}) {
  const { environmentId, jobs, now, onClose } = props;
  const gt = useGT();
  const threads = useQuietThreadShells();
  const { isMobile, setOpenMobile } = useSidebar();
  if (jobs.length === 0) return null;
  return (
    <section className="flex flex-col gap-1.5">
      <h3 className="font-medium text-foreground">
        <T>Local jobs</T>
      </h3>
      <ul className="flex flex-col gap-1.5">
        {jobs.map((job, index) => {
          const thread = atalayaJobThread(threads, environmentId, job.worktree);
          return (
            // oxlint-disable-next-line react/no-array-index-key -- jobs have no id, and two can share a worktree
            <li key={index}>
              <div className="flex items-baseline justify-between gap-3">
                {thread === null ? (
                  <span dir="auto" className="min-w-0 truncate">
                    {job.worktree ?? gt`Unknown`}
                  </span>
                ) : (
                  <Link
                    to="/$environmentId/$threadId"
                    params={buildThreadRouteParams(scopeThreadRef(environmentId, thread.id))}
                    dir="auto"
                    className="min-w-0 truncate rounded-sm text-foreground outline-hidden ring-ring hover:underline focus-visible:ring-2 focus-visible:ring-inset"
                    onClick={() => {
                      onClose();
                      if (isMobile) setOpenMobile(false);
                    }}
                  >
                    {thread.title}
                  </Link>
                )}
                {job.startedAt === null ? null : (
                  <span className="shrink-0">
                    {gt({
                      context: "how long a job has run",
                    })`${{ minutes: Math.max(0, Math.floor((now - job.startedAt) / 60_000)) }} min`}
                  </span>
                )}
              </div>
              {job.command === null ? null : (
                <code dir="ltr" className="line-clamp-2 font-mono text-2xs wrap-anywhere">
                  {job.command}
                </code>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function AtalayaActions(props: {
  readonly environmentId: EnvironmentId;
  readonly capacity: AtalayaCapacity;
  readonly now: number;
  readonly clock: (epochMs: number) => string;
  readonly euros: (amount: number) => string;
}) {
  const { environmentId, capacity, clock, euros } = props;
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const allowed = useAtomValue(serverEnvironment.atalayaOrder.permissionAtom(environmentId));
  const sendOrder = useAtomCommand(serverEnvironment.atalayaOrder, { reportFailure: false });
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [sentOrderId, setSentOrderId] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  if (!allowed || capacity.endsAt === null) return null;

  const extension = atalayaExtension(capacity, props.now);
  const busy = sending || capacity.order?.state === "pending";
  const failure =
    refusal ??
    (capacity.order?.state === "failed" && capacity.order.id === sentOrderId
      ? (capacity.order.detail ?? gt`The order failed.`)
      : null);
  const send = async (input: AtalayaOrderInput) => {
    setConfirming(false);
    setRefusal(null);
    setSending(true);
    const result = await sendOrder({ environmentId, input });
    setSending(false);
    if (result._tag === "Success") {
      setSentOrderId(result.value.orderId);
    } else {
      const error = squashAtomCommandFailure(result);
      setRefusal(error instanceof Error ? error.message : gt`The order failed.`);
    }
    registry.refresh(capacityQuery(environmentId));
  };
  const splitLabel = (split: AtalayaSplit) =>
    split === "auto"
      ? gt({ context: "CI gets a share by itself" })`Automatic`
      : gt`${{ count: split }} vCPU`;

  return (
    <div className="flex flex-col gap-2 border-t border-border/60 pt-2">
      {confirming && extension !== null ? (
        <>
          <p className="text-foreground">
            {extension.eur === null
              ? gt`Extend until ${{ time: clock(extension.endsAt) }}?`
              : gt`Extend until ${{ time: clock(extension.endsAt) }}? About ${{ price: euros(extension.eur) }} more.`}
          </p>
          <div className="flex justify-end gap-2">
            <Button size="xs" variant="ghost" onClick={() => setConfirming(false)}>
              <T>Cancel</T>
            </Button>
            <Button
              size="xs"
              onClick={() => void send({ _tag: "Extend", endsAt: extension.endsAt })}
            >
              <T>Extend</T>
            </Button>
          </div>
        </>
      ) : (
        <div className="flex items-center justify-between gap-2">
          <Select<AtalayaSplit>
            value={capacity.split}
            disabled={busy || capacity.state !== "ready"}
            onValueChange={(value) => {
              if (value !== null && value !== capacity.split)
                void send({ _tag: "Split", ciVcpus: value });
            }}
          >
            <SelectTrigger
              size="xs"
              variant="ghost"
              className="-ms-2.75"
              aria-label={gt`vCPU for CI`}
            >
              <SelectValue>
                {(value: AtalayaSplit) => gt`For CI: ${{ split: splitLabel(value) }}`}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {atalayaSplitOptions(capacity).map((split) => (
                <SelectItem key={split} value={split}>
                  {splitLabel(split)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <Button
            size="xs"
            variant="outline"
            disabled={busy || extension === null}
            onClick={() => setConfirming(true)}
          >
            {gt({ context: "add two hours to a rental" })`+2 h`}
          </Button>
        </div>
      )}
      {busy ? (
        <p role="status">
          <T>Applying the change…</T>
        </p>
      ) : failure === null ? null : (
        <p role="alert" className="text-error-foreground">
          {failure}
        </p>
      )}
    </div>
  );
}
