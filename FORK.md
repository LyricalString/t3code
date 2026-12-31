# T3 Code — Dymsa fork

Fork of <https://github.com/pingdotgg/t3code> (MIT) at `LyricalString/t3code`.
Cut from upstream `main` at `fa2ebe44425b709a8bbc5546394fb06709ed9b90` (2026-12-02), last
rebased over upstream `41d71e9a9237f83795810c5610ff0e04af84fbb6` (2026-12-26).
Work happens on `custom/dymsa`; `main` tracks upstream and carries no fork commits.

## Why

Agent runs here delegate to a Claude Code session whose model server lives on a
spot GPU box that gets reclaimed without warning. Upstream stops a turn after
10 minutes of provider retries, which is the wrong trade for a spot machine: the
provider comes back, and a turn killed at 10 minutes throws away work that would
have resumed by itself.

## Customizations

| #   | Change                                                                                                                                                                                                                                                                                                                              | Files                                                                                              |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 1   | Provider **retry** budget 10 min → 3 h, overridable with `T3CODE_PROVIDER_RETRY_BUDGET_MS`                                                                                                                                                                                                                                          | `packages/provider-core/src/server/failure.ts`                                                     |
| 1   | **Silence** budget (a request that returns no bytes at all) stays at upstream's 10 min, as its own constant                                                                                                                                                                                                                         | `packages/provider-core/src/server/failure.ts`, `ClaudeAdapter.ts`                                 |
| 2   | Color label on sidebar rows — a local hue per thread, set from the row's menu (retired 2026-12-02 by #3's migration; the row bar survives, fed by the phase catalog)                                                                                                                                                                | `apps/web/src/threadColors.ts`                                                                     |
| 3   | Thread **phases**: user-editable catalog; phase = reserved tag `phase:<slug>` — menu, row icon, settings, `t3 thread phase` + MCP (built and merged 2026-12-02, see §#3)                                                                                                                                                            | §#3                                                                                                |
| 4   | Fork **release** pipeline: `pnpm fork:release --version X.Y.Z` builds a signed arm64 dmg with the upstream builder and publishes it to this repo's GitHub Releases, which the installed app self-updates from; Touch ID / Associated-Domains passkeys are unavailable (no provisioning profile), Microsoft browser login unaffected | `scripts/fork-release.ts`, `scripts/build-desktop-artifact.ts`, `package.json`                     |
| 5   | **Retention**: `deleteIdleThreadsAfterDays` (off by default, per project) deletes whole conversation families idle that long, through the thread menu's own `thread.delete`. Never one with a pinned, snoozed, working, scheduled or recent thread                                                                                  | `apps/server/src/orchestration-v2/ThreadRetentionService.ts`, `packages/contracts/src/settings.ts` |

Measured 2026-12-02: a Qwen run died at 22 of 299 Claude Code retries, about 10
minutes in, while the spot box was being reprovisioned.

**Two timers, not one.** Upstream drives both the retry budget and the
unanswered-request watch from a single constant. The first version of this change
raised that constant, and four upstream tests went red:
`does not keep a turn silently running when Claude goes quiet after …` advance the
test clock by an hour and assert a failure surfaces. So the constants are split —
`PROVIDER_SILENCE_BUDGET_MS` keeps 10 minutes. That is the right split on the
merits too: a reclaim always emits retry notices, which is what the retry budget
watches, while a request that answers with nothing at all is a wedge and should
not hide for 3 hours.

The budget tests in `ClaudeAdapter.test.ts` and `CodexAdapter.test.ts` said
`"9 minutes"` / `"10 minutes"` literally, so they now say
`PROVIDER_RETRY_BUDGET_MS - 60_000` and `60_000`. Same assertions, and a future
budget change no longer needs test edits. The silence-watch test's sleep detector
now compares against `PROVIDER_SILENCE_BUDGET_MS`, which is what it counts.

## Cost of #1

A doomed turn can now hold its slot for 3 hours instead of 10 minutes, on a model
server where every turn holds a slot. That is the whole trade: patience in
exchange for a slower give-up. `T3CODE_PROVIDER_RETRY_BUDGET_MS=120000` puts it
back to 2 minutes for a session that should stop early.

## Running the fork

```sh
pnpm install          # run from INSIDE this checkout: corepack reads packageManager from the cwd,
                      # and from another project's directory it refuses (this machine's default is bun)
pnpm dev:desktop
```

Run it while the shipped app is closed: both use `~/.t3` and the same bundle id.
The installed app (`/Applications/T3 Code (Beta).app`, 0.1.13, `app.asar` dated
2026-11-20) is untouched while you run the fork from source; installing a fork
release (row #4) replaces it in place and the fork keeps updating in place.

## Seeing a change in the installed app

The installed app loads its interface from this checkout's `apps/web/dist`, through **View → Use
Custom Frontend…** (`customFrontend` in `~/.t3/userdata/desktop-settings.json`; check it there). So
an interface change needs no release:

| What changed                                                       | How to see it with the real threads                                                                 |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `apps/web`, or `packages/client-runtime` code the web uses         | `vp build` in `apps/web` (about 15 s). The window reloads itself and running agents carry on        |
| The same, with hot reload                                          | `vp run dev:web`, then paste its Local URL into **Use Custom Frontend…**. It starts only Vite       |
| `apps/server`, `apps/desktop`, or a field the server must now send | A fork release (row #4). Installing it restarts the app, which stops running agents: ask Alex first |

The new interface then talks to the older installed server until the next release. Give every new
field in a server reply a decoding default, or the part of the interface that reads it fails.

`vp` is not on the PATH here: use `node_modules/.bin/vp`. Full guide:
[custom-frontends.md](docs/user/custom-frontends.md).

## Verifying

```sh
pnpm --filter @t3tools/provider-core typecheck
env -C apps/server pnpm exec effect-tsgo tsrs --noEmit    # apps/server has no typecheck script
env -C apps/server pnpm exec vp test run src/orchestration-v2/Adapters/ClaudeAdapter.test.ts
env -C apps/server pnpm exec vp test run src/orchestration-v2/Adapters/CodexAdapter.test.ts

# for #2 (apps/web has no typecheck script either)
env -C apps/web pnpm exec effect-tsgo tsrs --noEmit
env -C apps/web pnpm exec vp test run --project unit src/uiStateStore.test.ts
env -C apps/web pnpm exec vp test run --project unit src/components/threadActionMenu.logic.test.ts
env -C apps/web pnpm exec vp test run --project unit src/hooks/useThreadActionMenu.test.ts
env -C apps/web pnpm exec vp test run --project browser src/components/Sidebar.browser.test.tsx
pnpm i18n:check
```

The CSS behind #2 is worth re-measuring after a Tailwind bump: build apps/web and grep the emitted
stylesheet for `before\:w-\[3px\]` and the five `before\:bg-*-500` rules. If they are absent the
feature is invisible rather than broken, which no test would catch.

## #2 — a color label on sidebar rows

A hue per conversation, set from the row's menu (right-click → Color → Red / Orange / Blue /
Violet / Green / None). Nothing interprets the hue: red is whatever the user decides it means.

**Local on purpose.** The value rides `uiStateStore` — zustand over localStorage key
`t3code:ui-state:v1`, which already keeps a `Record<threadId, …>` in `threadLastVisitedAtById`.
The alternative was a thread field like `tags`, which needs no migration (`payload_json`, and
`packages/contracts/src/threadTags.ts` proves an optional field decodes leniently against old rows)
but touches the command union, both domain event unions, the Orchestrator's admission, reducer and
mapping, `ProjectionStore` apply, both shell builders, the shell DTO and its JSON variant, the
optimistic wrapper, the relay's alerting switch and mobile — ten upstream files, most of them core,
so every rebase over upstream would conflict there. A local label costs one device's continuity and
saves that whole conflict surface. Mobile renders threads unchanged.

**The paint is a bar, not a background.** `apps/web/src/threadColors.ts` returns Tailwind `before:`
utilities appended to `rowSurfaceClassName` (`SidebarThreadRow.tsx`), so the row keeps its own
background and hover, selected, active and the draft tint still win exactly as upstream wrote them:
3 px wide, inset 6 px from top and bottom, at `left: 3px` inside the row's own padding and radius.
One class string covers both row styles (slim and card) because both consume that variable.
`threadActionRequiresOperate` answers false for `color*` — a read-only connection can still label.

**i18n.** Six new keys (Color, Red, Orange, Blue, Violet, Green; `None` already existed, and the
hues were already translated for a settings screen, so each new key copies that locale's existing
word). Do not run `gt generate` and commit the result: it rewrites all 11 catalogs' inline arrays and
diffs 3,000 lines for six words. Hand-add the keys in the repo's compact style instead —
`pnpm i18n:check` compares catalogs by content, not formatting, and passes either way (measured).
Strings live only under `apps/web`, so mobile and desktop catalogs are untouched.

## #3 — thread phases (built 2026-12-02)

A phase per conversation (defaults: designing / planning / implementing / blocked / urgent,
user-editable label + color + Lucide icon), painted as the #2 bar (color from the catalog) plus a
real row icon, settable from the row menu, the `t3` CLI and by agents over MCP.

**Phase is a tag, not a field.** The command `thread.tag.set` → event `thread.tags-updated` →
projection → shell DTO already exists upstream end-to-end with no product dispatch site — a
2026-12-02 refuter pass verified clients may send it (in the dispatch union, method-level Operate
authz, no per-command policy gate) and that the sidebar already receives `tags`. A dedicated field
would touch ~20 sites across contracts/Orchestrator/ProjectionStore and conflict on every rebase.
Reserved prefix `phase:`; slug ≤58 chars because `ThreadTag` caps at 64 (`threadTags.ts:7`) and
the prefix costs 6. A phase _change_ is two commands (clear old, set new) — same non-atomic class
as upstream pin; success is the SET's stored event.

**The catalog is a server setting** (`threadPhaseCatalog`, pattern `hiddenThreadTags`: read schema
_and_ patch struct in `contracts/src/settings.ts`, lenient default — no migration, syncs to every
client; mobile ignores the feature). Writes are Operate-gated: unlike #2's local colors, phase
menu items return true from `threadActionRequiresOperate`, so read-only connections see them
disabled — #2's `color*` exemption is deleted, not mirrored. Dispatch rides the existing
`v2.dispatchCommand` atom, which deliberately stays out of `CLIENT_GUARDED_RPC_SCOPES`.

**The row icon is tier 3** — a real Lucide element in the row's title line, knowingly paying the
rebase tax in `SidebarThreadRow.tsx` that #2 avoided by painting with classes only. The #2 bar
stays, its color derived from the catalog.

**Migration** retires #2: each stored hue dispatches one tag and is deleted only after that
thread's stored event confirms — hues park first in `t3code:thread-hue-pending:v1`, because the
ui-state store rewrites its whole blob from its own state and the hue field there is retired, so
an unlanded label kept in the blob would die on any unrelated UI write. Offline or read-only rows
retain their hue and retry on the next connect; a thread whose server already carries a phase, or
a hue that maps to none, drops without dispatch (neither ever painted a row). The adopt runs
synchronously at app startup, before the store's debounced persist can rewrite the blob.
Plan-refute verdict: holds-with-caveats @ 23d6d9a4; diff-refute 2026-12-02: holds, and the one
fragile test it flagged was made deterministic; the board (Kanvas `t3-phases`) keeps the log.

## #5: retention

Set it by project, in `projectSettingsOverrides` of `~/.t3/userdata/settings.json`; it has no screen, because
turning it on deletes for good. The value is in days, 7 at least, and `null` never deletes:

```json
"projectSettingsOverrides": { "<projectId>": { "deleteIdleThreadsAfterDays": 30 } }
```

The first sweep runs 15 minutes after the app starts, then every 15 minutes, 25 families at a time.
A family is a conversation with its subagents, side chats and forks. Agent transcripts outside T3
(`~/.claude`, `~/.codex`) are not touched.

## Syncing with upstream

```sh
git fetch upstream main
git rebase upstream/main custom/dymsa    # conflicts land only in the files above
```

After a rebase, rebuild the web catalogs instead of trusting git's merge: it silently kept about 500
old translations over upstream's newer ones on 2026-12-22. Check out upstream's
`apps/web/src/i18n/translations`, run `gt generate` in `apps/web`, copy back the fork's own keys from
the previous branch, then `vp fmt` the folder.
