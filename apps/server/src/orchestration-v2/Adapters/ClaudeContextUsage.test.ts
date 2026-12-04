import type { SDKControlGetContextUsageResponse } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vite-plus/test";

import { toContextUsageResult } from "./ClaudeContextUsage.ts";

const row = (
  id: NonNullable<SDKControlGetContextUsageResponse["categories"][number]["id"]>,
  kind: SDKControlGetContextUsageResponse["categories"][number]["kind"],
  tokens: number,
) => ({ id, name: id, kind, tokens, color: "x" });

const usage = {
  categories: [
    row("system_tools", "used", 5740),
    row("mcp_tools", "used", 900),
    row("mcp_tools_deferred", "deferred", 12_000),
    row("memory_files", "used", 1133),
    row("messages", "used", 4000),
    row("free_space", "free", 108_257),
    row("autocompact_buffer", "buffer", 33_000),
  ],
  totalTokens: 11_773.4,
  maxTokens: 150_000,
  rawMaxTokens: 200_000,
  percentage: 8,
  gridRows: [],
  model: "claude",
  memoryFiles: [{ path: "/Users/someone/project/CLAUDE.md", type: "Project", tokens: 1133 }],
  mcpTools: [
    { name: "a", serverName: "linear", tokens: 500 },
    { name: "b", serverName: "linear", tokens: 300 },
    { name: "c", serverName: "github", tokens: 100 },
    { name: "d", serverName: "github", tokens: 9000, isLoaded: false },
  ],
  agents: [],
  systemTools: [
    { name: "Bash", tokens: 2000 },
    { name: "Read", tokens: 3740 },
  ],
  isAutoCompactEnabled: true,
  autoCompactThreshold: 117_000,
  messageBreakdown: {
    toolCallTokens: 0,
    toolResultTokens: 0,
    attachmentTokens: 0,
    assistantMessageTokens: 0,
    userMessageTokens: 0,
    redirectedContextTokens: 0,
    unattributedTokens: 0,
    toolCallsByType: [{ name: "Read", callTokens: 100, resultTokens: 2400 }],
    attachmentsByType: [],
  },
  apiUsage: null,
} as unknown as SDKControlGetContextUsageResponse;

describe("toContextUsageResult", () => {
  it("drops deferred rows and attributes each row's tokens to its parts", () => {
    const result = toContextUsageResult(usage);
    expect(result.totalTokens).toBe(11_773);
    expect(result.autoCompactThreshold).toBe(117_000);
    expect(result.categories.map((category) => category.id)).toEqual([
      "system_tools",
      "mcp_tools",
      "memory_files",
      "messages",
      "free_space",
      "autocompact_buffer",
    ]);
    const items = Object.fromEntries(result.categories.map((c) => [c.id, c.items]));
    expect(items.system_tools).toEqual([
      { label: "Read", tokens: 3740 },
      { label: "Bash", tokens: 2000 },
    ]);
    expect(items.mcp_tools).toEqual([
      { label: "linear", tokens: 800 },
      { label: "github", tokens: 100 },
    ]);
    expect(items.memory_files).toEqual([{ label: "project/CLAUDE.md", tokens: 1133 }]);
    expect(items.messages).toEqual([{ label: "Read", tokens: 2500 }]);
  });

  it("omits the threshold when auto-compaction is off", () => {
    expect(toContextUsageResult({ ...usage, isAutoCompactEnabled: false })).not.toHaveProperty(
      "autoCompactThreshold",
    );
  });
});
