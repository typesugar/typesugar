/**
 * Docs and examples write `import { invariant } from "@typesugar/contracts"`.
 * The transformer strips the decorator but the import survives, so the BUILT
 * runtime entry must actually export the name — otherwise ESM linking
 * fails ("does not provide an export named 'invariant'") before any code runs.
 * Without the transformer the stub leaves the target unchanged and warns once
 * that nothing is being checked.
 */
import { describe, it, expect, vi } from "vitest";
import * as path from "path";
import { pathToFileURL } from "url";
import { execFileSync } from "child_process";

const ESM_ENTRY = pathToFileURL(path.resolve(__dirname, "../dist/index.js")).href;

describe("runtime entry exports invariant", () => {
  it("a real ESM import of { invariant } from the built entry links and runs", () => {
    const script =
      `import { invariant, requires } from ${JSON.stringify(ESM_ENTRY)};\n` +
      `if (typeof invariant !== "function") throw new Error("not a function");\n` +
      `requires(true);\n` +
      `process.stdout.write("ok");\n`;
    const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8",
    });
    expect(out).toBe("ok");
  });

  it("the stub keeps the decorated target and warns that nothing is checked", async () => {
    const mod = await import(ESM_ENTRY);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      class Range {
        constructor(
          public min: number,
          public max: number
        ) {}
      }
      // Legacy class decorator call shape: (target) => replacement | undefined
      expect(mod.invariant((self: Range) => self.min <= self.max, "msg")(Range)).toBeUndefined();
      expect(new Range(1, 2).max).toBe(2);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("@invariant"));
    } finally {
      warn.mockRestore();
    }
  });
});
