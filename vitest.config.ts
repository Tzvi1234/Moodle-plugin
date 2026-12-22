import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [{ name: "markdown", transform: (code, id) => (id.endsWith(".md") ? `export default ${JSON.stringify(code)}` : undefined) }],
  test: { testTimeout: 40_000, hookTimeout: 60_000, fileParallelism: false },
});
