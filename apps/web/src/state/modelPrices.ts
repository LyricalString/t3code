import { createModelPricesQuery } from "@t3tools/client-runtime/state/model-prices";

import { connectionAtomRuntime } from "../connection/runtime";

export const modelPricesQuery = createModelPricesQuery(connectionAtomRuntime);
