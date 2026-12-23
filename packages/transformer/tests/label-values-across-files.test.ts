/**
 * A labeled block in an expression (`const r = let: {…}`) doesn't parse as written. Its value has
 * its type in every other file, in whatever order a bundler or an editor asks for the files, and
 * when its own file comes from the disk cache.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import { createPipeline, type PipelineOptions } from "../src/pipeline.js";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-label-values-")));
fs.symlinkSync(path.resolve(pkgRoot, "../../node_modules"), path.join(dir, "node_modules"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const HEADER = `import "typesugar/required";
import "@typesugar/std/syntax/do";
`;
const LIST = "export const values = let: { a << [1, 2] } yield: { a + 1 };\n";
const PROMISE = "export const values = let: { a << Promise.resolve(1) } yield: { a + 1 };\n";
const PLAIN = "export const values = [1, 2];\n";

const values = path.join(dir, "values.ts");
const user = path.join(dir, "user.ts");

describe("the value of a labeled block in another file", () => {
  beforeEach(() => {
    fs.writeFileSync(path.join(dir, "package.json"), `{"type":"module","private":true}`);
    fs.writeFileSync(
      path.join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          strict: true,
          types: [],
          skipLibCheck: true,
          noEmit: true,
        },
        files: ["user.ts", "values.ts"],
      })
    );
    fs.writeFileSync(values, HEADER + LIST);
    fs.writeFileSync(
      user,
      `${HEADER}import { values } from "./values.js";
export const doubled = let: { v << values } yield: { v * 2 };
`
    );
  });

  const pipelineWith = (options: PipelineOptions = {}) =>
    createPipeline(path.join(dir, "tsconfig.json"), { strict: true, ...options });
  type Pipeline = ReturnType<typeof pipelineWith>;
  const doubled = (pipeline: Pipeline) => {
    const { code, diagnostics } = pipeline.transform(user);
    expect(diagnostics).toEqual([]);
    return /doubled = (.*);/.exec(code)?.[1];
  };
  const errors = (pipeline: Pipeline) => pipeline.strictTypecheck().map((d) => d.messageText);

  it("has its type before its own file is expanded", () => {
    const pipeline = pipelineWith();
    expect(doubled(pipeline)).toBe("values.map(v => v * 2)");
    expect(errors(pipeline)).toEqual([]);
  });

  it.each([true, false])("has its new type after an edit (reported: %j)", (isReported) => {
    const pipeline = pipelineWith();
    doubled(pipeline);
    for (const [text, expected] of [
      [HEADER + PROMISE, "values.then(v => v * 2)"],
      [PLAIN, "values.map(v => v * 2)"],
      [HEADER + PROMISE, "values.then(v => v * 2)"],
    ]) {
      fs.writeFileSync(values, text);
      if (isReported) pipeline.invalidate(values);
      else pipeline.transform(values);
      expect(doubled(pipeline)).toBe(expected);
      expect(errors(pipeline)).toEqual([]);
    }
  });

  it("has its type in a file that TypeScript finds only behind another block", () => {
    // As written, the import below the block is a part of the template.
    const text = `${HEADER}export const label = \`\${let: { a << [1] } yield: { a }}\`;
import { doubled } from "./user.js";
export const total: number[] = doubled;
`;
    fs.writeFileSync(path.join(dir, "entry.ts"), text);
    const config = path.join(dir, "tsconfig.entry.json");
    fs.writeFileSync(config, `{ "extends": "./tsconfig.json", "files": ["entry.ts"] }`);
    const pipeline = createPipeline(config, { strict: true });
    pipeline.transform(path.join(dir, "entry.ts"));
    expect(doubled(pipeline)).toBe("values.map(v => v * 2)");
  });

  it("does not loop over a file that its reader doesn't know", () => {
    const readFile = (name: string) =>
      path.basename(name) === "values.ts" ? undefined : ts.sys.readFile(name);
    expect(errors(pipelineWith({ readFile })).length).toBeGreaterThan(0);
  });

  it("is checked when its file comes from the disk cache", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const check = () => {
      log.mockClear();
      const pipeline = pipelineWith({ diskCache: path.join(dir, "cache"), verbose: true });
      const found = errors(pipeline);
      pipeline.cleanup();
      return { found, hits: log.mock.calls.filter(([m]) => /Disk cache hit/.test(m)).length };
    };
    expect(check()).toEqual({ found: [], hits: 0 });
    expect(check()).toEqual({ found: [], hits: 2 });
    log.mockRestore();
  });
});
