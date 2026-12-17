import { describe, expect, it } from "vitest";
import { parseModel } from "./types.js";

describe("parseModel", () => {
  it("parses provider/model without a variant", () => {
    expect(parseModel("opencode-go/gpt-6-luna")).toStrictEqual({
      providerID: "opencode-go",
      modelID: "gpt-6-luna",
    });
  });

  it("parses provider/model#variant", () => {
    expect(parseModel("opencode-go/gpt-6-luna#xhigh")).toStrictEqual({
      providerID: "opencode-go",
      modelID: "gpt-6-luna",
      variant: "xhigh",
    });
  });

  it("splits on the first slash only, preserving slashes in the model id", () => {
    expect(parseModel("openrouter/anthropic/claude")).toStrictEqual({
      providerID: "openrouter",
      modelID: "anthropic/claude",
    });
  });

  it("combines a slash-containing model id with a variant", () => {
    expect(parseModel("openrouter/anthropic/claude#high")).toStrictEqual({
      providerID: "openrouter",
      modelID: "anthropic/claude",
      variant: "high",
    });
  });

  it("omits the variant key entirely for a trailing empty variant", () => {
    expect(parseModel("provider/model#")).toStrictEqual({
      providerID: "provider",
      modelID: "model",
    });
  });

  it("keeps only the first variant segment when multiple # are present", () => {
    expect(parseModel("provider/model#a#b")).toStrictEqual({
      providerID: "provider",
      modelID: "model",
      variant: "a",
    });
  });

  it("throws on references without a usable provider/model split", () => {
    for (const ref of ["gpt-6-luna", "/model", "provider/", "", "provider/#variant"]) {
      expect(() => parseModel(ref)).toThrow(`Invalid model reference "${ref}"`);
    }
  });
});
