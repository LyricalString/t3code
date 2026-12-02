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

## Running the fork

```sh
pnpm install
T3CODE_PROVIDER_RETRY_BUDGET_MS=120000 pnpm dev:desktop   # optional: shorten the budget to watch it fire
pnpm dev:desktop                                          # default: 3 hours
```

Run it while the shipped app is closed: both use `~/.t3` and the same bundle id.
The installed app (`/Applications/T3 Code (Beta).app`, 0.1.11, `app.asar` dated
2026-11-20) is untouched by this fork, so the fork and that build drift apart.

## Syncing with upstream

```sh
git fetch upstream main
git rebase upstream/main custom/dymsa    # conflicts land only in the files below
```

## Customizations

| # | Change | Files | Why |
|---|---|---|---|
| 1 | Provider retry budget 10 min → 3 h, overridable with `T3CODE_PROVIDER_RETRY_BUDGET_MS` | `packages/provider-core/src/server/failure.ts` | Measured 2026-12-02: a Qwen run died at 22 of 299 Claude Code retries, ~10 minutes, while the spot box was reprovisioned. |

The budget tests in `ClaudeAdapterV2.test.ts` and `CodexAdapterV2.test.ts` said
`"9 minutes"` / `"10 minutes"` literally, so they now say
`PROVIDER_RETRY_BUDGET_MS - 60_000` and `60_000`. Same assertions, and a future
budget change no longer needs test edits.

## Known costs of #1

- One constant feeds two timers: the retry budget *and* the watch that fails a
  turn whose request gets no bytes at all (`Claude sent nothing for …`). Raising
  it to 3 hours means a genuinely wedged request, with no retry events at all,
  now goes unnoticed for 3 hours instead of 10 minutes. A reclaim always emits
  retry events, so this fork's case is covered by the retry timer; split the two
  constants if the blind spot ever bites.
- That message interpolates the constant, so it now reads "sent nothing for 180
  minutes". Left alone to keep the diff small and rebases clean.
