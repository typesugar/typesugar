/**
 * Codec's annotations as JSDoc tags, and `codecSchema` for the defaults a tag
 * can't hold: through the real transformer, and the generated schema is run.
 */
import { describe, expect, it } from "vitest";
import * as path from "path";
import * as ts from "typescript";
import "../src/macros.js";
import * as runtime from "../src/index.js";
// From source: the transformer is not a dependency of this package.
import { TransformationPipeline } from "../../transformer/src/pipeline.js";

const DIR = path.resolve(__dirname, "../__codec_tags__");
const MAIN = path.join(DIR, "main.ts");
const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  strictPropertyInitialization: false,
  skipLibCheck: true,
  noEmit: true,
  paths: { "@typesugar/codec": [path.resolve(__dirname, "../src/index.ts")] },
};

const IMPORT = `import "@typesugar/codec";\n`;

function expand(main: string, others: Record<string, string> = {}) {
  const files = new Map([[MAIN, main]]);
  for (const [name, text] of Object.entries(others)) files.set(path.join(DIR, name), text);
  const pipeline = new TransformationPipeline(OPTIONS, [...files.keys()], {
    readFile: (f: string) => files.get(f) ?? ts.sys.readFile(f),
    fileExists: (f: string) => files.has(f) || ts.sys.fileExists(f),
  });
  const { code, diagnostics } = pipeline.transform(MAIN);
  const errors = diagnostics.filter((d) => d.severity === "error");
  return {
    code,
    errors: errors.map((d) => d.message),
    at: errors.map((d) => main.slice(d.start, d.start! + d.length!)),
  };
}

function schemaIn(code: string, name: string): runtime.Schema {
  const js = ts.transpileModule(`${code}\nexport { ${name} as result };`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports: { result?: runtime.Schema } = {};
  new Function("require", "exports", js)(() => runtime, exports);
  return exports.result!;
}

/** The errors of plain `tsc`, which doesn't know typesugar. */
function tscErrors(source: string): string[] {
  const host = ts.createCompilerHost(OPTIONS);
  const { getSourceFile, fileExists } = host;
  host.fileExists = (f) => f === MAIN || fileExists(f);
  host.getSourceFile = (f, ...rest) =>
    f === MAIN ? ts.createSourceFile(f, source, rest[0], true) : getSourceFile(f, ...rest);
  const program = ts.createProgram([MAIN], OPTIONS, host);
  const file = program.getSourceFile(MAIN)!;
  return ts
    .getPreEmitDiagnostics(program, file)
    .map((d) => `TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`);
}

const DECORATED = `${IMPORT}@codec({ version: 3, format: "json" })
class User {
  name: string;
  @since(2) @defaultValue("") email: string;
  @since(2) @defaultValue(-1) score: number;
  @since(3) @defaultValue({ theme: "light", sizes: [1, 2] }) settings: object;
  @removed(3) legacy?: string;
  @renamed(3, "mail") contact: string;
}`;
const TAGGED = `${IMPORT}/** @codec({ version: 3, format: "json" }) */
interface User {
  name: string;
  /** @since(2) @defaultValue("") */
  email: string;
  /**
   * Points so far.
   * @since(2) added with the game
   * @defaultValue(-1)
   */
  score: number;
  /**
   * @since(3)
   * @defaultValue({
   *   theme: "light",
   *   sizes: [1, 2],
   * })
   */
  settings: object;
  /** @removed(3) */
  legacy?: string;
  /** @renamed(3, "mail") */
  contact: string;
}`;

describe("codec's annotations as JSDoc tags", () => {
  it("give the schema that the decorators give", () => {
    const [decorated, tagged] = [DECORATED, TAGGED].map((source) => expand(source));
    expect(tagged!.errors).toEqual([]);
    expect(decorated!.errors).toEqual([]);
    const schema = schemaIn(tagged!.code, "UserSchema");
    expect(schema).toEqual(schemaIn(decorated!.code, "UserSchema"));
    expect(
      runtime.createJsonCodec(schema).decodeAny('{"name":"a","mail":"m","legacy":"x"}')
    ).toEqual({
      name: "a",
      email: "",
      score: -1,
      settings: { theme: "light", sizes: [1, 2] },
      contact: "m",
    });
  });

  it("work on a class's fields, beside decorators with other names", () => {
    const { code, errors } = expand(
      `${IMPORT}/** @codec(2) */\nclass A {\n/** @since(2) */\n@defaultValue(new Date(7)) at: Date;\n}`
    );
    expect(errors).toEqual([]);
    expect(schemaIn(code, "ASchema").fields).toEqual([
      { name: "at", type: "date", since: 2, defaultValue: new Date(7) },
    ]);
  });

  it("are valid TypeScript as written", () => {
    expect(tscErrors(TAGGED)).toEqual([]);
  });

  it("are read from the interface that declares an inherited field", () => {
    const base = `export interface Base {\n/** @since(2) @defaultValue([{ a: 1 }]) */\ntags: object[];\n}`;
    const main = `${IMPORT}import type { Base } from "./base";\n/** @codec(2) */\ninterface User extends Base { name: string }`;
    const { code, errors } = expand(main, { "base.ts": base });
    expect(errors).toEqual([]);
    expect(schemaIn(code, "UserSchema").fields).toContainEqual({
      name: "tags",
      type: "array",
      since: 2,
      defaultValue: [{ a: 1 }],
    });
    // The other file's error has no place in this one: it is at the tag here.
    const broken = expand(main, { "base.ts": base.replace("@since(2)", "@since(V)") });
    expect(broken.errors).toEqual([expect.stringMatching(/`V` isn't one/)]);
    expect(broken.at[0]).toMatch(/^@codec\(2\)/);
  });

  it("leave documentation alone", () => {
    const field = `/**\n * Shown since @since(9) of the design.\n * @since 1.4.0\n * @defaultValue "light"\n */\ntheme: string;`;
    const { code, errors } = expand(`${IMPORT}/** @codec(2) */\ninterface A {\n${field}\n}`);
    expect(errors).toEqual([]);
    expect(schemaIn(code, "ASchema").fields).toEqual([{ name: "theme", type: "string" }]);
  });

  it.each([
    ["two tags", "/** @since(2) @since(3) */\na?: string;", /more than one @since/, /^@since\(3\)/],
    [
      "a tag and a decorator",
      "/** @since(2) */\n@since(2) a?: string;",
      /more than one @since/,
      /^@since/,
    ],
    [
      "two decorators",
      "@removed(2) @removed(2) a?: string;",
      /more than one @removed/,
      /^@removed/,
    ],
    ["a name", "/** @since(V2) */\na?: string;", /`V2` isn't one/, /^V2$/],
    [
      "a default to compute",
      "/** @defaultValue(new Date()) */\na?: string;",
      /codecSchema<T>/,
      /^new Date\(\)$/,
    ],
    ["no parentheses", "/** @since 2 */\na?: string;", /Write @since\(2\)/, /^@since 2/],
    ["a string version", '/** @since("2") */\na?: string;', /numeric literal version/, /^@since/],
    ["half a rename", "/** @renamed(2) */\na?: string;", /string literal old name/, /^@renamed/],
    ["a version not reached", "/** @since(5) */\na?: string;", /@codec: field 'a'/, /a\?: string/],
  ])("report %s", (_, field, message, at) => {
    const found = expand(`${IMPORT}/** @codec(2) */\nclass A {\n${field}\n}`);
    expect(found.errors).toEqual([expect.stringMatching(message)]);
    expect(found.at[0]).toMatch(at);
  });

  it("report more than one @codec", () => {
    for (const marks of [
      "/**\n * @codec(1)\n * @codec(2)\n */",
      "/** @codec(1) */\n@codec(2)",
      "@codec(1) @codec(2)",
    ]) {
      const { errors, code } = expand(`${IMPORT}${marks}\nclass A { a: string }`);
      expect(errors.length, marks).toBeGreaterThan(0);
      for (const error of errors) expect(error).toMatch(/'A' has more than one @codec/);
      expect(code).not.toContain("ASchema");
    }
  });
});

describe("codecSchema", () => {
  const TYPE = `const LATER = new Date(7);
const theme = "dark" as "dark" | "light";
interface Settings {
  name: string;
  /** @since(2) */
  theme: "dark" | "light";
  /** @since(3) */
  at: Date;
  /** @since(3) @defaultValue(12) */
  size: number;
}\n`;
  const source = (call: string) =>
    `import { codecSchema } from "@typesugar/codec";\n${TYPE}export const S = ${call};\n`;

  it("adds defaults that are expressions to what the tags say", () => {
    const main = source("codecSchema<Settings>(3, { theme, at: LATER })");
    expect(tscErrors(main)).toEqual([]);
    const { code, errors } = expand(main);
    expect(errors).toEqual([]);
    expect(code).not.toContain("codecSchema");
    const schema = schemaIn(code, "S");
    expect(schema).toMatchObject({ name: "Settings", version: 3 });
    expect(runtime.createJsonCodec(schema).decodeAny('{"name":"a"}')).toEqual({
      name: "a",
      theme: "dark",
      at: new Date(7),
      size: 12,
    });
  });

  it("takes a type from a .d.ts, under another name", () => {
    const { code, errors } = expand(
      `import { codecSchema as schemaOf } from "@typesugar/codec";\nimport type { Settings as Prefs } from "./settings";\nconst NOW = new Date(3);\nexport const S = schemaOf<Prefs>({ version: 3 }, { theme: "light", at: NOW });\n`,
      { "settings.d.ts": `export ${TYPE.slice(TYPE.indexOf("interface"))}` }
    );
    expect(errors).toEqual([]);
    expect(schemaIn(code, "S").fields[2]).toMatchObject({ name: "at", defaultValue: new Date(3) });
  });

  it("takes no defaults when the tags hold them all", () => {
    const main = `import { codecSchema } from "@typesugar/codec";\ninterface A {\n/** @since(2) @defaultValue(1) */\na: number;\n}\nexport const S = codecSchema<A>(2, {});\n`;
    expect(tscErrors(main)).toEqual([]);
    expect(runtime.createJsonCodec(schemaIn(expand(main).code, "S")).decodeAny("{}")).toEqual({
      a: 1,
    });
  });

  it("is checked against each field's type by plain tsc", () => {
    const errorsOf = (defaults: string) =>
      tscErrors(source(`codecSchema<Settings>(3, ${defaults})`));
    expect(errorsOf(`{ theme: "blue", at: LATER }`)).toEqual([expect.stringMatching(/"blue"/)]);
    expect(errorsOf(`{ theme, at: 7 }`)).toEqual([expect.stringMatching(/'Date'/)]);
    expect(errorsOf(`{ theme, at: LATER, them: 1 }`)).toEqual([expect.stringMatching(/'them'/)]);
  });

  it.each([
    ["a missing default", "<Settings>(3, { theme })", /field 'at'/],
    ["a default given twice", "<Settings>(3, { theme, at: LATER, size: 1 })", /'size' already has/],
    ["no such field", "<Settings>(3, { theme, at: LATER, x: 1 } as any)", /object literal/],
    ["a field the type lacks", "<Settings>(3, { theme, at: LATER, x: 1 })", /'x' is not a field/],
    ["a spread", "<Settings>(3, { ...{ theme }, at: LATER })", /field: value/],
    ["no type", "(3, { theme, at: LATER })", /name the type/],
    ["a type with no declaration", "<{ a: 1 }>(3, {})", /name the type/],
    ["a type alias", "<Partial<Settings>>(3, {})", /interface or class/],
    ["a computed version", "<Settings>(1 + 2, { theme, at: LATER })", /literal values/],
    ["no defaults", "<Settings>(3)", /object literal/],
  ])("reports %s", (_, call, message) => {
    expect(expand(source(`codecSchema${call}`)).errors).toEqual([expect.stringMatching(message)]);
  });

  it("reports a type that also has @codec", () => {
    const main = `import { codecSchema } from "@typesugar/codec";\n/** @codec(1) */\ninterface A { a: string }\nexport const S = codecSchema<A>(1, {});\n`;
    expect(expand(main).errors).toEqual([expect.stringMatching(/'A' already has a @codec/)]);
  });

  it("throws when the transformer hasn't run", () => {
    expect(() => runtime.codecSchema<{ a: number }>(1, { a: 1 })).toThrow(/transformer/);
  });
});
