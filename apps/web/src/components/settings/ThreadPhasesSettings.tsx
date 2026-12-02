import { useState } from "react";
import {
  MAX_THREAD_PHASES,
  type ThreadPhaseColor,
  type ThreadPhaseEntry,
} from "@t3tools/contracts/settings";
import { T, useGT } from "gt-react";
import { PlusIcon, XIcon } from "lucide-react";

import { PHASE_ICON_CHOICES, resolvePhaseIcon } from "../../threadPhases";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";
import { DEFAULT_THREAD_PHASE_CATALOG } from "@t3tools/contracts/settings";
import { cn } from "~/lib/utils";

// Mirrors threadColors' bar classes: green renders emerald, like the row bar.
const COLOR_DOT_CLASS: Record<ThreadPhaseColor, string> = {
  red: "bg-red-500",
  orange: "bg-orange-500",
  blue: "bg-blue-500",
  violet: "bg-violet-500",
  green: "bg-emerald-500",
};

const COLOR_VALUES = Object.keys(COLOR_DOT_CLASS) as ReadonlyArray<ThreadPhaseColor>;

function sameCatalog(
  left: ReadonlyArray<ThreadPhaseEntry>,
  right: ReadonlyArray<ThreadPhaseEntry>,
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (entry, index) =>
        entry.id === right[index]?.id &&
        entry.label === right[index]?.label &&
        entry.color === right[index]?.color &&
        entry.icon === right[index]?.icon,
    )
  );
}

/**
 * Fork customization #3: edits the phase menu catalog. Writes go out per commit; the row label
 * stays a draft until blur or Enter, so half-typed text never reaches the server.
 */
export function ThreadPhasesRow() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const catalog = settings.threadPhaseCatalog;
  const mixed = useScopedSettingsMixed(["threadPhaseCatalog"]);
  const save = (threadPhaseCatalog: ReadonlyArray<ThreadPhaseEntry>) =>
    updateSettings({ threadPhaseCatalog });
  const nextId = () => {
    const used = new Set(catalog.map((entry) => entry.id));
    let taken = catalog.length + 1;
    while (used.has(`phase-${taken}`)) taken += 1;
    return `phase-${taken}`;
  };
  return (
    <SettingsRow
      serverScoped
      settingKeys={["threadPhaseCatalog"]}
      {...searchableSetting("thread-phases")}
      description={gt`Choices in every phase menu, with the color and icon shown on each thread row.`}
      resetAction={
        !mixed && sameCatalog(catalog, DEFAULT_THREAD_PHASE_CATALOG) ? null : (
          <SettingResetButton
            ariaLabel={gt`Reset thread phases to default`}
            onClick={() => save(DEFAULT_THREAD_PHASE_CATALOG)}
          />
        )
      }
    >
      <div className="flex flex-col gap-1.5 pt-3 pb-2">
        {catalog.map((entry, index) => (
          <PhaseEntryFields
            key={entry.id}
            entry={entry}
            index={index}
            onChange={(next) =>
              save(catalog.map((candidate) => (candidate.id === entry.id ? next : candidate)))
            }
            onRemove={() => save(catalog.filter((candidate) => candidate.id !== entry.id))}
          />
        ))}
        <div>
          <Button
            variant="ghost-muted"
            size="compact"
            aria-disabled={catalog.length >= MAX_THREAD_PHASES || undefined}
            onClick={
              catalog.length >= MAX_THREAD_PHASES
                ? undefined
                : () =>
                    save([
                      ...catalog,
                      {
                        id: nextId(),
                        // Placeholder text the user replaces; content, not chrome, like a thread title.
                        // oxlint-disable-next-line t3code/no-untranslated-copy -- user content placeholder, like a thread title
                        label: "New phase",
                        color: "blue",
                        icon: "tag",
                      },
                    ])
            }
          >
            <PlusIcon />
            <T>Add phase</T>
          </Button>
        </div>
      </div>
    </SettingsRow>
  );
}

function PhaseEntryFields(props: {
  entry: ThreadPhaseEntry;
  index: number;
  onChange: (entry: ThreadPhaseEntry) => void;
  onRemove: () => void;
}) {
  const gt = useGT();
  const { entry, onChange } = props;
  const colorLabel = (color: ThreadPhaseColor) =>
    color === "red"
      ? gt`Red`
      : color === "orange"
        ? gt`Orange`
        : color === "blue"
          ? gt`Blue`
          : color === "violet"
            ? gt`Violet`
            : gt`Green`;
  const [draft, setDraft] = useState(entry.label);
  const [draftSource, setDraftSource] = useState(entry.label);
  if (draftSource !== entry.label) {
    setDraftSource(entry.label);
    setDraft(entry.label);
  }
  const commitLabel = () => {
    const label = draft.trim();
    if (label === "" || label === entry.label) {
      setDraft(entry.label);
      return;
    }
    onChange({ ...entry, label });
  };
  return (
    <div
      role="group"
      aria-label={gt`Phase ${{ number: props.index + 1 }}`}
      className="flex flex-wrap items-center gap-2"
    >
      <Input
        nativeInput
        size="sm"
        className="w-40"
        aria-label={gt`Label`}
        value={draft}
        maxLength={32}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commitLabel}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
      />
      <span className="flex items-center gap-1">
        {COLOR_VALUES.map((color) => (
          <Button
            key={color}
            variant="ghost-muted"
            size="icon-sm"
            aria-label={colorLabel(color)}
            aria-pressed={entry.color === color}
            onClick={() => onChange({ ...entry, color })}
          >
            <span aria-hidden className={cn("size-3.5 rounded-full", COLOR_DOT_CLASS[color])} />
          </Button>
        ))}
      </span>
      <span className="flex items-center gap-1">
        {PHASE_ICON_CHOICES.map((icon) => {
          const ChoiceIcon = resolvePhaseIcon(icon);
          return (
            <Button
              key={icon}
              variant="ghost-muted"
              size="icon-sm"
              // The icon's own Lucide name, an identifier like a branch name, not UI copy.
              aria-label={icon}
              aria-pressed={entry.icon === icon}
              onClick={() => onChange({ ...entry, icon })}
            >
              <ChoiceIcon aria-hidden />
            </Button>
          );
        })}
      </span>
      <Button
        variant="ghost-muted"
        size="icon-sm"
        className="ms-auto"
        aria-label={gt`Remove phase ${{ number: props.index + 1 }}`}
        onClick={props.onRemove}
      >
        <XIcon />
      </Button>
    </div>
  );
}
