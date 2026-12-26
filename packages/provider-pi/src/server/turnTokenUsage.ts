import type { OrchestrationV2ProviderTurn } from "@t3tools/contracts/orchestrationV2";
import type { TurnRequestTokenUsage, TurnTokenUsage } from "@t3tools/contracts/providerRuntime";

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;

const tokens = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;

/** One finished assistant message from Pi's `message_end`, as a billed request. */
export function piRequestTokenUsage(
  message: unknown,
  fallbackId: string,
): TurnRequestTokenUsage | undefined {
  const source = record(message);
  const usage = record(source?.["usage"]);
  if (source === undefined || usage === undefined) return undefined;
  const inputTokens = tokens(usage["input"]);
  const cachedInputTokens = tokens(usage["cacheRead"]);
  const cacheCreationTokens = tokens(usage["cacheWrite"]);
  const outputTokens = tokens(usage["output"]);
  if (inputTokens + cachedInputTokens + cacheCreationTokens + outputTokens === 0) return undefined;
  const reasoningTokens = Math.min(outputTokens, tokens(usage["reasoning"]));
  const provider = text(source["provider"]);
  const modelId = text(source["model"]);
  const atMs = tokens(source["timestamp"]);
  const content = Array.isArray(source["content"]) ? source["content"] : [];
  const tools = content.flatMap((part) => {
    const block = record(part);
    const name = block?.["type"] === "toolCall" ? text(block["name"]) : undefined;
    return name === undefined ? [] : [name];
  });
  return {
    id: (text(source["responseId"]) ?? fallbackId).slice(0, 512),
    // Same `provider/model` shape as the thread's model selection, so both price alike.
    ...(modelId === undefined
      ? {}
      : { model: provider === undefined ? modelId : `${provider}/${modelId}` }),
    ...(atMs > 0 ? { atMs } : {}),
    inputTokens,
    ...(cachedInputTokens > 0 ? { cachedInputTokens } : {}),
    ...(cacheCreationTokens > 0 ? { cacheCreationTokens } : {}),
    outputTokens,
    ...(reasoningTokens > 0 ? { reasoningTokens } : {}),
    ...(tools.length > 0 ? { tools } : {}),
  };
}

/**
 * Sums a turn's requests; Pi's own session stats only describe context pressure.
 * Running updates leave out the request list to keep the wire small.
 */
export function piTurnTokenUsage(
  requests: ReadonlyArray<TurnRequestTokenUsage>,
  status: OrchestrationV2ProviderTurn["status"],
  includeRequests: boolean,
): TurnTokenUsage | undefined {
  if (requests.length === 0) return undefined;
  let uncached = 0;
  let cachedInputTokens = 0;
  let cacheCreationTokens = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;
  const models = new Set<string>();
  for (const request of requests) {
    uncached += request.inputTokens;
    cachedInputTokens += request.cachedInputTokens ?? 0;
    cacheCreationTokens += request.cacheCreationTokens ?? 0;
    outputTokens += request.outputTokens;
    reasoningTokens += request.reasoningTokens ?? 0;
    if (request.model !== undefined) models.add(request.model);
  }
  return {
    usageScope: "main_agent",
    usageStatus: status === "completed" ? "complete" : "partial",
    hasSubagents: false,
    inputTokens: uncached + cachedInputTokens + cacheCreationTokens,
    cachedInputTokens,
    cacheCreationTokens,
    outputTokens,
    ...(reasoningTokens > 0 ? { reasoningTokens } : {}),
    ...(models.size > 0 ? { models: [...models] } : {}),
    ...(includeRequests ? { requests } : {}),
  };
}
