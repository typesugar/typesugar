/**
 * `compileGen`, `@compiled`, `fusePipeline`, `@fused` and `specializeSchema`
 * rewrite the calls of effect's `Effect` and `Schema`: whatever name the file
 * gives them, and no other module that has their name.
 */
import * as path from "node:path";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";
import "../src/macros.js";
// From source: the transformer is not a dependency of this package.
import { TransformationPipeline } from "../../transformer/src/pipeline.js";

const DIR = path.resolve(import.meta.dirname, "../__effect_module__");
const MAIN = path.join(DIR, "main.ts");
let main = "";
const files: Record<string, string> = {
  "fx.ts": `export { Effect as Fx, Schema as S } from "effect";`,
  "constants.ts": `import { Effect } from "effect";\nexport const Fx = Effect;`,
  // Its package before effect 3.10, which isn't installed here.
  "old.ts": `export { Schema as S } from "@effect/schema";`,
  "own.ts": `export const Effect: any = {};\nexport const Schema: any = {};`,
};
const read = (f: string) => (f === MAIN ? main : files[path.relative(DIR, f)]);
// One for all cases: each replaces the text of `main.ts`.
const pipeline = new TransformationPipeline(
  {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    skipLibCheck: true,
  },
  [MAIN, ...Object.keys(files).map((name) => path.join(DIR, name))],
  {
    readFile: (f: string) => read(f) ?? ts.sys.readFile(f),
    fileExists: (f: string) => read(f) !== undefined || ts.sys.fileExists(f),
  }
);

function expand(imports: string, code: string) {
  main = `import { compileGen, compiled, fusePipeline, fused, specializeSchema } from "@typesugar/effect";
${imports}\n${code}`;
  pipeline.invalidate(MAIN);
  const r = pipeline.transform(MAIN);
  return {
    code: r.code.replace(/\s+/g, " "),
    messages: r.diagnostics.map((d) => d.message),
  };
}

describe("effect's Effect", () => {
  const gen = (X: string) => `${X}.gen(function* () { return yield* ${X}.succeed(1); })`;
  const maps = (X: string) => `${X}.map(${X}.map(${X}.succeed(1), String), Number)`;
  const uses = (X: string) => `/** @compiled */\nexport const a = () => ${gen(X)};
/** @fused */\nexport const b = () => ${maps(X)};`;
  const calls = (X: string) => `export const c = compileGen(${gen(X)});
export const d = fusePipeline(${maps(X)});`;

  it.each([
    [`import { Effect } from "effect";`, "Effect"],
    [`import { Effect as Fx } from "effect";`, "Fx"],
    [`import * as Effect from "effect/Effect";`, "Effect"],
    [`import * as Fx from "effect/Effect";`, "Fx"],
    [`import { Fx } from "./fx.js";`, "Fx"],
    [`import { Effect as E } from "effect";\nconst Fx = E;`, "Fx"],
    [`import { Fx } from "./constants.js";`, "Fx"],
  ])("is rewritten: %s", (imports, X) => {
    const { code, messages } = expand(imports, `${uses(X)}\n${calls(X)}`);
    expect(messages).toEqual([]);
    expect(code.match(new RegExp(`\\b${X}\\.suspend\\(`, "g"))).toHaveLength(2);
    // One map for the two, in b and in d.
    expect(code.match(new RegExp(`\\b${X}\\.map\\(${X}\\.succeed\\(1\\), `, "g"))).toHaveLength(2);
    expect(code).not.toContain(`${X}.gen(`);
  });

  it.each([
    ["the file's own", `const Effect: any = {};`],
    ["a variable that can change", `import { Effect as E } from "effect";\nlet Effect = E;`],
    ["another module's", `import { Effect } from "./own.js";`],
    ["another export of effect's", `import { Stream as Effect } from "effect";`],
    ["another module of effect's", `import * as Effect from "effect/Stream";`],
    ["all of effect", `import * as Effect from "effect";`],
  ])("isn't %s", (_, imports) => {
    const { code, messages } = expand(imports, uses("Effect"));
    expect(messages).toEqual([]);
    expect(code).toContain(gen("Effect"));
    expect(code).toContain(maps("Effect"));
    const [message] = expand(imports, `export const c = compileGen(${gen("Effect")});`).messages;
    expect(message).toMatch(/argument must be an Effect\.gen/);
  });

  it("isn't a parameter with its name", () => {
    const { code } = expand(
      `import { Effect } from "effect";`,
      `/** @compiled */\nexport const a = (Effect: any) => ${gen("Effect")};`
    );
    expect(code).toContain(gen("Effect"));
  });
});

describe("effect's Schema", () => {
  const FALLBACK = /falling back to runtime decoding/;

  it.each([
    [`import { Schema } from "effect";`, "Schema"],
    [`import { Schema as S } from "effect";`, "S"],
    [`import * as S from "effect/Schema";`, "S"],
    [`import { S } from "./fx.js";`, "S"],
    [`import { S } from "./old.js";`, "S"],
    [`import { Schema as S } from "@effect/schema";`, "S"],
    [`import * as S from "@effect/schema/Schema";`, "S"],
  ])("is specialized: %s", (imports, X) => {
    const { code, messages } = expand(
      imports,
      `export const a = specializeSchema(${X}.Struct({ n: ${X}.Tuple(${X}.Number, ${X}.String) }));`
    );
    expect(messages).toEqual([]);
    expect(code).toContain(`=== "number"`);
    expect(code).not.toContain("decodeUnknownSync");
  });

  it.each([
    ["the file's own", `const Schema: any = {};`],
    ["another module's", `import { Schema } from "./own.js";`],
  ])("isn't %s", (_, imports) => {
    const { messages } = expand(imports, `export const a = specializeSchema(Schema.Number);`);
    expect(messages).toEqual([expect.stringMatching(FALLBACK)]);
  });
});
