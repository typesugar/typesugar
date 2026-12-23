/**
 * A package that is installed twice, as npm does when two dependents can't
 * share one. TypeScript then shows the first copy's file in place of the
 * second's, and refuses such a stand-in from another program's host. The check
 * of the expanded program reuses the files of the program as written.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import { emitDeclarations } from "../src/declarations.js";
import { createPipeline } from "../src/pipeline.js";

const installed = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../node_modules/@typesugar"
);

/** A package that takes its type from its own copy of `twice`. */
const dependent = (name: string) => ({
  [`node_modules/${name}/package.json`]: JSON.stringify({ name, version: "1.0.0" }),
  [`node_modules/${name}/index.d.ts`]: `export { size } from "twice";\n`,
  [`node_modules/${name}/node_modules/twice/package.json`]: JSON.stringify({
    name: "twice",
    version: "1.0.0",
  }),
  [`node_modules/${name}/node_modules/twice/index.d.ts`]: "export declare const size: number;\n",
});

const FILES: Record<string, string> = {
  "package.json": JSON.stringify({
    name: "app",
    type: "module",
    typesugar: { requiredGuard: "off" },
  }),
  "tsconfig.json": JSON.stringify({
    compilerOptions: {
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "Bundler",
      skipLibCheck: true,
      rootDir: "src",
      types: [],
    },
    include: ["src"],
  }),
  "src/index.ts": `import { comptime } from "@typesugar/macros";
import { size as one } from "one";
import { size as two } from "two";
export const three = comptime(() => 1 + 2);
export const wrong: string = one + two + three;
`,
  ...dependent("one"),
  ...dependent("two"),
};

let dir: string;

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ts-duplicate-packages-")));
  for (const [name, text] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  fs.symlinkSync(installed, path.join(dir, "node_modules/@typesugar"), "dir");
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const codes = (diagnostics: readonly ts.Diagnostic[]) => diagnostics.map((d) => d.code);

describe("a package that is installed twice", () => {
  it.each([true, "incremental"] as const)("the bundler plugin, strict: %s", (strict) => {
    const pipeline = createPipeline(path.join(dir, "tsconfig.json"), { strict });
    expect(codes(pipeline.strictTypecheck())).toEqual([2322]);
  });

  it("emitDeclarations", () => {
    expect(codes(emitDeclarations({ cwd: dir, declarationDir: "types" }).diagnostics)).toEqual([
      2322,
    ]);
  });
});
