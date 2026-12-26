import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

/** The prices the Usage page charges, for views that cost a thread's turns. */
export function createModelPricesQuery<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:server:model-prices",
    tag: WS_METHODS.serverGetModelPrices,
    staleTimeMs: 10 * 60_000,
    idleTtlMs: 10 * 60_000,
  });
}
