import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Output-formatting tests assert on raw text; keep picocolors off no matter
    // what the runner environment forces (CI sets FORCE_COLOR).
    env: { NO_COLOR: "1" },
  },
});