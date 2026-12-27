/** The package's main entry, bundled for a browser. Needs `pnpm --filter @typesugar/fp build`. */
import { describe, it, expect } from "vitest";
import { buildSync } from "esbuild";
import { runInNewContext } from "node:vm";

/** What `contents`, a module whose default export is a value, gives in a browser. */
function inBrowser(contents: string): any {
  const { outputFiles } = buildSync({
    stdin: { contents, resolveDir: __dirname },
    bundle: true,
    platform: "browser",
    format: "iife",
    globalName: "bundled",
    write: false,
    logLevel: "silent",
  });
  return runInNewContext(`${outputFiles[0].text}; bundled.default`, { queueMicrotask });
}

describe("@typesugar/fp in a browser", () => {
  it("is bundled, and works", () => {
    expect(
      inBrowser(`import { isValid } from "@typesugar/fp"; export default isValid({ value: 1 });`)
    ).toBe(true);
  });

  it("has no line to read", async () => {
    const read = inBrowser(
      `import { Console, runIO } from "@typesugar/fp"; export default runIO(Console.Console.readLine());`
    );
    await expect(read).rejects.toMatchObject({ message: "stdin not available" });
  });
});
