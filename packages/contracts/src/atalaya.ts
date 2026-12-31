import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { NonNegativeInt, PositiveInt } from "./baseSchemas.ts";

/** Atalaya splits boxes with CI in steps of 8 vCPU, up to 3 boxes of 32. */
export const ATALAYA_SPLIT_STEP = 8;
const ATALAYA_SPLIT_MAX = 96;
/** The longest a rented machine may still run, counted from now. */
export const ATALAYA_MAX_REMAINING_MS = 12 * 60 * 60_000;

export const AtalayaSplit = Schema.Union([
  Schema.Literal("auto"),
  NonNegativeInt.check(Schema.isLessThanOrEqualTo(ATALAYA_SPLIT_MAX)).check(
    Schema.isMultipleOf(ATALAYA_SPLIT_STEP),
  ),
]);
export type AtalayaSplit = typeof AtalayaSplit.Type;

export const AtalayaSetupStep = Schema.Literals(["boot", "docker", "tools", "browser", "database"]);
export type AtalayaSetupStep = typeof AtalayaSetupStep.Type;

export const AtalayaMachine = Schema.Struct({
  vcpus: NonNegativeInt,
  ciVcpus: NonNegativeInt,
  /** It takes work now. Without a `setup`, a machine that is not ready has stopped answering. */
  ready: Schema.Boolean,
  setup: Schema.NullOr(
    Schema.Struct({
      step: PositiveInt,
      steps: PositiveInt,
      /** Null for a step this version does not know. */
      kind: Schema.NullOr(AtalayaSetupStep),
      startedAt: Schema.NullOr(NonNegativeInt),
    }),
  ),
});
export type AtalayaMachine = typeof AtalayaMachine.Type;

export const AtalayaCapacity = Schema.Struct({
  state: Schema.Literals(["off", "searching", "preparing", "ready", "unsupervised"]),
  /** Where local checks run. */
  workOn: Schema.Literals(["mac", "cloud"]),
  /** Only the machines that take work now. */
  totalVcpus: NonNegativeInt,
  /** Every rented machine; empty from a server that does not send them. */
  machines: Schema.Array(AtalayaMachine).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  /** The part of `totalVcpus` lent to CI now. */
  ciVcpus: NonNegativeInt,
  split: AtalayaSplit,
  /** CI jobs waiting; null when Atalaya cannot tell. */
  ciQueue: Schema.NullOr(NonNegativeInt),
  /** Epoch ms when the machines are deleted. */
  endsAt: Schema.NullOr(NonNegativeInt),
  /** VAT included; null when a machine's price is unknown. */
  eurPerHour: Schema.NullOr(Schema.Number),
  /** The busiest machine per resource; empty without a recent reading. */
  resources: Schema.Array(
    Schema.Struct({
      kind: Schema.Literals(["cpu", "memory", "disk"]),
      percent: Schema.Number,
      high: Schema.Boolean,
    }),
  ),
  jobs: Schema.Array(
    Schema.Struct({
      /** The worktree's folder name, not its path. */
      worktree: Schema.NullOr(Schema.String),
      /** Atalaya has already taken out environment assignments. */
      command: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
      startedAt: Schema.NullOr(NonNegativeInt),
    }),
  ),
  /** The latest order for these machines, whoever sent it. */
  order: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      state: Schema.Literals(["pending", "done", "failed"]),
      detail: Schema.NullOr(Schema.String),
    }),
  ),
});
export type AtalayaCapacity = typeof AtalayaCapacity.Type;

export const AtalayaOrderInput = Schema.Union([
  /** An absolute end, so a repeated order never adds the time twice. */
  Schema.TaggedStruct("Extend", { endsAt: PositiveInt }),
  Schema.TaggedStruct("Split", { ciVcpus: AtalayaSplit }),
]);
export type AtalayaOrderInput = typeof AtalayaOrderInput.Type;

export const AtalayaOrderResult = Schema.Struct({ orderId: Schema.String });
export type AtalayaOrderResult = typeof AtalayaOrderResult.Type;

export class AtalayaOrderError extends Schema.TaggedError<AtalayaOrderError>()(
  "AtalayaOrderError",
  {
    /** Atalaya's own reason for refusing; null when it could not be reached. */
    reason: Schema.NullOr(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason === null
      ? "Could not reach Atalaya."
      : `Atalaya refused the order: ${this.reason}.`;
  }
}
