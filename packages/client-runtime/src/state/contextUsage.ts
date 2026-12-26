import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

/** Read only while a client shows the breakdown; nothing streams it. */
export function createContextUsageQuery<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:provider:context-usage",
    tag: WS_METHODS.providerContextUsageRead,
    staleTimeMs: 5_000,
    idleTtlMs: 30_000,
  });
}
