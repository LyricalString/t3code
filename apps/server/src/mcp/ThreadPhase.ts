import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** A thread's phase is one reserved tag, `phase:<slug>`; the CLI spells clear as `none`. */
export const THREAD_PHASE_TAG_PREFIX = "phase:" as const;

/** ThreadTag caps tags at 64 characters and this prefix costs 6, so the slug caps at 58. */
const threadPhaseSlugPattern = /^[a-z0-9][a-z0-9-]{0,57}$/;

export const ThreadPhaseSlug = Schema.String.check(Schema.isPattern(threadPhaseSlugPattern));
export type ThreadPhaseSlug = typeof ThreadPhaseSlug.Type;

const decodePhaseSlug = Schema.decodeEffect(ThreadPhaseSlug);

export const phaseTagName = (slug: ThreadPhaseSlug) =>
  `${THREAD_PHASE_TAG_PREFIX}${slug}` as `${typeof THREAD_PHASE_TAG_PREFIX}${string}`;

/** Case-insensitive on purpose: ThreadTag imposes no charset (contracts threadTags.ts:8-12,
 *  measured 2026-12-02), so a `Phase:x` tag could exist and must not evade phase cleanup. */
export const isPhaseTag = (tag: string) => tag.toLowerCase().startsWith(THREAD_PHASE_TAG_PREFIX);

/** Parses the shared `slug | none` grammar; `null` means "clear". */
export const parseThreadPhaseArgument = (
  value: string,
): Effect.Effect<ThreadPhaseSlug | null, OrchestratorMcpFailure> =>
  value === "none"
    ? Effect.succeed(null)
    : decodePhaseSlug(value).pipe(
        Effect.mapError(
          () =>
            new OrchestratorMcpFailure({
              code: "invalid_request",
              message:
                `Phase "${value}" is not a slug. Use lowercase letters, digits and hyphens, ` +
                'starting with a letter or digit (max 58). Pass "none" to clear.',
            }),
        ),
      );
