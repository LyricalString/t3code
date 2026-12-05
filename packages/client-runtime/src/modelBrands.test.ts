import { describe, expect, it } from "vite-plus/test";

import { modelBrandForSlug } from "./modelBrands.ts";

describe("modelBrandForSlug", () => {
  it("names the lab behind a routed open-weights model", () => {
    expect(modelBrandForSlug("deepseek-4-1-flash-1017")?.id).toBe("deepseek");
    expect(modelBrandForSlug("verda-inference/deepseek-4-1-flash-1017")?.id).toBe("deepseek");
    expect(modelBrandForSlug("verda/Qwen3.8-flash-next")?.id).toBe("qwen");
    expect(modelBrandForSlug("glm-5")?.id).toBe("zhipu");
    expect(modelBrandForSlug("kimi-k3")?.id).toBe("kimi");
  });

  it("leaves a provider's own models to its icon", () => {
    expect(modelBrandForSlug("claude-opus-5-5")).toBeNull();
    expect(modelBrandForSlug("gpt-6")).toBeNull();
    expect(modelBrandForSlug(null)).toBeNull();
  });
});
