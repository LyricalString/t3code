import { describe, expect, it } from "vite-plus/test";

import { modelBrandForSlug } from "./modelBrands.ts";

describe("modelBrandForSlug", () => {
  it("names the lab from the model family or the author segment", () => {
    expect(modelBrandForSlug("verda-inference/deepseek-4-1-flash-1017")?.id).toBe("deepseek");
    expect(modelBrandForSlug("verda/Qwen3.8-flash-next")?.id).toBe("qwen");
    expect(modelBrandForSlug("glm-5")?.id).toBe("zhipu");
    expect(modelBrandForSlug("meta-llama/llama-4-maverick")?.id).toBe("meta");
    expect(modelBrandForSlug("mistralai/devstral-medium")?.id).toBe("mistral");
    expect(modelBrandForSlug("x-ai/grok-5")?.id).toBe("xai");
    expect(modelBrandForSlug("openrouter/google/some-new-model")?.id).toBe("google");
    expect(modelBrandForSlug("phind-codellama")).toBeNull();
    expect(modelBrandForSlug("my-finetune")).toBeNull();
    expect(modelBrandForSlug(null)).toBeNull();
  });

  it("leaves a harness's own lab to the harness icon", () => {
    expect(modelBrandForSlug("claude-opus-5-5", "claudeAgent")).toBeNull();
    expect(modelBrandForSlug("gpt-6", "codex")).toBeNull();
    expect(modelBrandForSlug("anthropic/claude-opus-5-5", "pi")?.id).toBe("anthropic");
    expect(modelBrandForSlug("gpt-oss-120b", "claudeAgent")?.id).toBe("openai");
  });
});
