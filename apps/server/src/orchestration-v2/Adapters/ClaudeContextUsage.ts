import type { SDKControlGetContextUsageResponse } from "@anthropic-ai/claude-agent-sdk";
import type {
  ProviderContextUsageCategory,
  ProviderContextUsageItem,
} from "@t3tools/contracts/provider";

const MAX_ITEMS = 50;

type Usage = SDKControlGetContextUsageResponse;
type Item = { readonly label: string; readonly tokens: number };

const tokenCount = (value: number) => Math.max(0, Math.round(value));

const topItems = (items: ReadonlyArray<Item>): ReadonlyArray<ProviderContextUsageItem> =>
  items
    .map((item) => ({ label: item.label.slice(0, 512), tokens: tokenCount(item.tokens) }))
    .filter((item) => item.tokens > 0)
    .toSorted((a, b) => b.tokens - a.tokens)
    .slice(0, MAX_ITEMS);

const sumBy = (entries: ReadonlyArray<Item>): ReadonlyArray<Item> => {
  const totals = new Map<string, number>();
  for (const entry of entries)
    totals.set(entry.label, (totals.get(entry.label) ?? 0) + entry.tokens);
  return [...totals].map(([label, tokens]) => ({ label, tokens }));
};

const fileLabel = (path: string) => path.split(/[\\/]/).filter(Boolean).slice(-2).join("/");

const itemsFor = (id: string | undefined, usage: Usage): ReadonlyArray<Item> => {
  switch (id) {
    case "system_prompt":
      return (usage.systemPromptSections ?? []).map((s) => ({ label: s.name, tokens: s.tokens }));
    case "system_tools":
      return (usage.systemTools ?? []).map((t) => ({ label: t.name, tokens: t.tokens }));
    case "mcp_tools":
      return sumBy(
        usage.mcpTools
          .filter((tool) => tool.isLoaded !== false)
          .map((tool) => ({ label: tool.serverName, tokens: tool.tokens })),
      );
    case "mcp_instructions":
      return (usage.mcpInstructions ?? []).map((m) => ({ label: m.serverName, tokens: m.tokens }));
    case "custom_agents":
      return usage.agents.map((agent) => ({ label: agent.agentType, tokens: agent.tokens }));
    case "memory_files":
      return usage.memoryFiles.map((file) => ({
        label: fileLabel(file.path),
        tokens: file.tokens,
      }));
    case "skills":
      return (usage.skills?.skillFrontmatter ?? []).map((s) => ({
        label: s.name,
        tokens: s.tokens,
      }));
    case "messages": {
      const breakdown = usage.messageBreakdown;
      if (breakdown === undefined) return [];
      return [
        ...breakdown.toolCallsByType.map((tool) => ({
          label: tool.name,
          tokens: tool.callTokens + tool.resultTokens,
        })),
        ...breakdown.attachmentsByType.map((a) => ({ label: a.name, tokens: a.tokens })),
      ];
    }
    default:
      return [];
  }
};

/** Deferred rows are tool schemas outside the window, so they never take a cell. */
const toContextUsageCategories = (usage: Usage): ReadonlyArray<ProviderContextUsageCategory> =>
  usage.categories.flatMap((category) => {
    if (category.kind === "deferred" || category.isDeferred === true) return [];
    const id = category.id ?? category.name.toLowerCase().replaceAll(/\W+/g, "_");
    return [
      {
        id: id.slice(0, 128),
        name: category.name.slice(0, 256),
        kind: category.kind,
        tokens: tokenCount(category.tokens),
        items: topItems(itemsFor(category.id, usage)),
      },
    ];
  });

export const toContextUsageResult = (usage: Usage) => ({
  totalTokens: tokenCount(usage.totalTokens),
  maxTokens: tokenCount(usage.maxTokens),
  ...(usage.isAutoCompactEnabled && usage.autoCompactThreshold !== undefined
    ? { autoCompactThreshold: tokenCount(usage.autoCompactThreshold) }
    : {}),
  categories: toContextUsageCategories(usage).slice(0, 32),
});
