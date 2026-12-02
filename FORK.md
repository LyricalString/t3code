# T3 Code — Dymsa fork

Fork of <https://github.com/pingdotgg/t3code> (MIT) at `LyricalString/t3code`.
Cut from upstream `main` at `fa2ebe44425b709a8bbc5546394fb06709ed9b90` (2026-12-02).
Work happens on `custom/dymsa`; `main` tracks upstream and carries no fork commits.

## Why

Agent runs here delegate to a Claude Code session whose model server lives on a
spot GPU box that gets reclaimed without warning. Upstream stops a turn after
10 minutes of provider retries, which is the wrong trade for a spot machine: the
provider comes back, and a turn killed at 10 minutes throws away work that would
have resumed by itself.

## Customizations

| #   | Change                                                                                                      | Files                                                                |
| --- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| 1   | Provider **retry** budget 10 min → 3 h, overridable with `T3CODE_PROVIDER_RETRY_BUDGET_MS`                  | `packages/provider-core/src/server/failure.ts`                       |
| 1   | **Silence** budget (a request that returns no bytes at all) stays at upstream's 10 min, as its own constant | `packages/provider-core/src/server/failure.ts`, `ClaudeAdapterV2.ts` |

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

The budget tests in `ClaudeAdapterV2.test.ts` and `CodexAdapterV2.test.ts` said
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
The installed app (`/Applications/T3 Code (Beta).app`, 0.1.11, `app.asar` dated
2026-11-20) is untouched by this fork, so the fork and that build drift apart.

## Verifying

```sh
pnpm --filter @t3tools/provider-core typecheck
env -C apps/server pnpm exec effect-tsgo tsrs --noEmit    # apps/server has no typecheck script
env -C apps/server pnpm exec vp test run src/orchestration-v2/Adapters/ClaudeAdapterV2.test.ts
env -C apps/server pnpm exec vp test run src/orchestration-v2/Adapters/CodexAdapterV2.test.ts
```

## Planned #2 — colour label on sidebar rows (not built)

Goal: a user-set hue per conversation (red = P1, orange = P2 …) painted on the sidebar row.

Painting is one place: `rowSurfaceClassName`, `apps/web/src/components/sidebar/SidebarThreadRow.tsx:1136`
(slim row = `h-9`, `px-2.5`, `gap-2.5`, `rounded-md`; the `card` variant is the other row style and would
need its own pass). The picker is one item in `buildThreadActionMenuItems`
(`apps/web/src/components/threadActionMenu.logic.ts:173`); submenus and `checked` already work (Snooze uses
one), so no new menu machinery.

Plumbing is the cost, and the shape to imitate is `thread.tag.set` / `thread.pin`. Two ways to carry the value:

- **A. Thread field, like `tags`.** No migration: the thread record is serialized into
  `orchestration_v2_projection_threads.payload_json`, and `tags` proves an optional field decodes leniently
  across old rows (`packages/contracts/src/threadTags.ts:16`). But it touches the command union, BOTH domain
  event unions, the Orchestrator admission + reducer + command-to-event mapping, `ProjectionStore` apply and
  its `updated_at`-preserving list, BOTH shell builders plus the shell DTO and its JSON variant, the optimistic
  wrapper, the relay's alerting switch, and mobile. Wide diff, so every upstream rebase conflicts in core files.
- **B. Local-only map** (threadId → hue) kept client-side. Few files, no event-sourced state, no relay or
  updated_at question, and the smallest rebase surface — right for a fork. Cost: the label does not follow the
  thread to another device or to mobile.

Either way: any new word ("Colour", "None") goes through General Translation — 11 locales per app, and a
string in `packages/client-runtime` or `packages/shared` lands in all three apps' catalogs (33 files), which
`pnpm i18n:check` enforces. Tests to imitate: `runtimeLayer.test.ts:4000` (tag.set, asserts `updated_at`
unchanged), `threadCommands.test.ts:456`, `useThreadActionMenu.test.ts`.

## Syncing with upstream

```sh
git fetch upstream main
git rebase upstream/main custom/dymsa    # conflicts land only in the files above
```
