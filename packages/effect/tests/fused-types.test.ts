/**
 * What `fusePipeline` and `@fused` make has the types of what they were given:
 * its callbacks write no types for their parameters. `typesugar check --strict`
 * and `build --strict` check this code.
 */
import * as path from "path";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";
import { TransformationPipeline } from "../../transformer/dist/pipeline.js";
import "../src/macros.js";

const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  allowJs: true,
  skipLibCheck: true,
};
const HEAD = `import { Effect } from "effect";\nimport { fused, fusePipeline } from "@typesugar/effect";\n`;
const USER = `const user = Effect.succeed({ name: "ann" });\n`;

const texts = new Map<string, string>();
const pipelineFor = (name: string, text: string, options: ts.CompilerOptions = {}) => {
  const file = path.resolve(__dirname, "..", name);
  texts.set(file, text);
  const pipeline = new TransformationPipeline({ ...OPTIONS, ...options }, [file], {
    readFile: (f: string) => texts.get(f) ?? ts.sys.readFile(f),
    fileExists: (f: string) => texts.has(f) || ts.sys.fileExists(f),
  });
  return { file, pipeline };
};

function expand(source: string, name = "__fused_in.ts", options?: ts.CompilerOptions): string {
  const { file, pipeline } = pipelineFor(name, HEAD + source, options);
  const { code, diagnostics } = pipeline.transform(file);
  expect(diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  return code;
}

function typeErrors(code: string): string[] {
  const { file, pipeline } = pipelineFor("__fused_out.ts", code);
  const program: ts.Program = pipeline.getProgram();
  return program
    .getSemanticDiagnostics(program.getSourceFile(file))
    .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
}

const MAP = "Effect.map(Effect.map(user, (u) => u.name), (name) => name.length)";
const FLAT_MAP = `Effect.flatMap(Effect.map(user, ({ name }) => name), (name) =>
  name === "" ? Effect.fail("empty" as const) : Effect.succeed([name]))`;
const THREE = `Effect.map(${MAP}, (n) => ({ n }))`;
const NO_PARAMETER = `Effect.map(Effect.map(user, () => "x"), (s) => s.length)`;

describe("the callbacks of a fused pipeline keep their types", () => {
  it.each([
    ["two maps", MAP, "Effect.Effect<number>"],
    ["a map and a flatMap", FLAT_MAP, `Effect.Effect<string[], "empty">`],
    ["three maps", THREE, "Effect.Effect<{ n: number }>"],
    ["a callback without a parameter", NO_PARAMETER, "Effect.Effect<number>"],
  ])("%s", (_, pipeline, type) => {
    const code = expand(`${USER}
export const a: ${type} = fusePipeline(${pipeline});
/** @fused */
export function f(): ${type} { return ${pipeline}; }
`);
    // Each is one map.
    expect(code).not.toMatch(/fusePipeline\(|map\(Effect\.map/);
    expect(typeErrors(code)).toEqual([]);
  });

  it("and a wrong one is an error", () => {
    const code = expand(`${USER}export const a: Effect.Effect<string> = fusePipeline(${MAP});\n`);
    expect(typeErrors(code)).toEqual([expect.stringContaining("'number' is not assignable")]);
  });

  // The fused call has no place for them: `"a" | "b"` would be `string`.
  it.each([
    [
      "the inner call",
      `Effect.map(Effect.map<{ name: string }, never, never, "a" | "b">(user, () => "a"), (k) => sizes[k])`,
    ],
    [
      "the outer call",
      `Effect.map<string, never, never, number>(Effect.map(user, (u) => u.name), (s) => s.length)`,
    ],
  ])("type arguments on %s: left as written", (_, pipeline) => {
    const code = expand(`${USER}const sizes = { a: 1, b: 2 };
export const a: Effect.Effect<number> = fusePipeline(${pipeline});
export const s = sizes;
`);
    expect(code).toMatch(/Effect\.map(<[^(]*>)?\(Effect\.map/);
    expect(typeErrors(code)).toEqual([]);
  });

  it("a JavaScript file that is type-checked is left as written", () => {
    const code = expand(`${USER}export const a = fusePipeline(${MAP});\n`, "__fused_in.mjs", {
      checkJs: true,
    });
    expect(code).toContain("Effect.map(Effect.map(");
  });

  it("in a JavaScript file no types are written", () => {
    const code = expand(`${USER}export const a = fusePipeline(${MAP});\n`, "__fused_in.mjs");
    expect(code).toMatch(/\(\w+, \w+\) => \w+ => /);
    const { diagnostics } = ts.transpileModule(code, {
      reportDiagnostics: true,
      fileName: "a.mjs",
      compilerOptions: { allowJs: true },
    });
    expect(diagnostics).toEqual([]);
  });
});
