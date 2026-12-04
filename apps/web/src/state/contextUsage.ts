import { createContextUsageQuery } from "@t3tools/client-runtime/state/context-usage";

import { connectionAtomRuntime } from "../connection/runtime";

export const contextUsageQuery = createContextUsageQuery(connectionAtomRuntime);
