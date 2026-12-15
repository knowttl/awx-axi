import { configDefaults, defineConfig } from "vitest/config";
import { StrictReporter } from "./scripts/vitest-strict-reporter.js";

export default defineConfig({
  test: {
    allowOnly: false,
    exclude: [...configDefaults.exclude, "test/live/**"],
    reporters: ["default", new StrictReporter()],
  },
});
