import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { ESLint, type Linter } from "eslint";
import plugin from "../src/index.js";

describe("the plugin object", () => {
  it("reports the package.json version", () => {
    const { version } = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8")
    );
    expect(plugin.meta?.version).toBe(version);
    for (const processor of Object.values(plugin.processors!)) {
      expect(processor.meta?.version).toBe(version);
    }
  });
});

it("the showcase's assertions hold", async () => {
  await import("../examples/showcase.js");
});

// A flat config object without `files` applies only to files another object
// selects, so ESLint ignores `.ts` files when a preset is the whole config.
it("the recommended preset alone lints every TypeScript extension", async () => {
  const eslint = new ESLint({
    overrideConfigFile: true,
    overrideConfig: [
      plugin.configs!.recommended as Linter.Config,
      { rules: { "no-var": "error" } },
    ],
  });
  for (const extension of ["ts", "tsx", "mts", "cts"]) {
    const [result] = await eslint.lintText("var x = 1;\n", { filePath: `fixture.${extension}` });
    expect(result.messages.map((m) => m.ruleId ?? m.message)).toEqual(["no-var"]);
  }
});
