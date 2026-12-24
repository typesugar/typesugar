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

function expand(
  main: string,
  others: Record<string, string> = {},
  dir = DIR,
  paths: Record<string, string[]> = {}
) {
  const mainFile = path.join(dir, "main.ts");
  const files = new Map([[mainFile, main]]);
  for (const [name, text] of Object.entries(others)) files.set(path.join(dir, name), text);
  const options = { ...OPTIONS, paths: { ...OPTIONS.paths, ...paths } };
  const pipeline = new TransformationPipeline(options, [...files.keys()], {
    readFile: (f: string) => files.get(f) ?? ts.sys.readFile(f),
    fileExists: (f: string) => files.has(f) || ts.sys.fileExists(f),
  });
  const { code, diagnostics } = pipeline.transform(mainFile);
  const errors = diagnostics.filter((d) => d.severity === "error");
  return {
    code,
    errors: errors.map((d) => d.message),
    warnings: diagnostics.filter((d) => d.severity === "warning").map((d) => d.message),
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

  it.each([
    ["tags", "/**\n * @derive(Eq)\n * @codec(2)\n */", '/** @since(2) @defaultValue("") */'],
    ["decorators", "@derive(Eq)\n@codec({ version: 2 })", '@since(2) @defaultValue("")'],
  ])("stand on a class with a derive, as %s", (_, onClass, onField) => {
    const { code, errors, warnings } = expand(
      `import { codec, defaultValue, since } from "@typesugar/codec";
import { derive } from "typesugar";
import type { Eq } from "typesugar";
${onClass}
export class User {
  constructor(public name: string) {}
  ${onField} email: string = "";
}`,
      {},
      DIR,
      { typesugar: [path.resolve(__dirname, "../../typesugar/src/index.ts")] }
    );
    const others = warnings.filter((w) => !w.includes("as a decorator is a retired form"));
    expect([...errors, ...others]).toEqual([]);
    // The derive compares the field, and the schema has what is said about it.
    expect(code).toMatch(/const Eq\b[^;]*\.email === /);
    expect(schemaIn(code, "UserSchema").fields).toEqual([
      { name: "name", type: "string" },
      { name: "email", type: "string", since: 2, defaultValue: "" },
    ]);
  });

  it("that another file writes as decorators are that file's to report", () => {
    const base = `import { since } from "@typesugar/codec";\nexport class Base { @since(2) tag?: string; }`;
    const main = `${IMPORT}import { Base } from "./base";\n/** @codec(2) */\nclass User extends Base { name: string }`;
    const { code, errors, warnings } = expand(main, { "base.ts": base });
    expect([...errors, ...warnings]).toEqual([]);
    expect(code).toMatch(/name: "tag",[^}]*since: 2/);
  });

  it("leave documentation alone", () => {
    const field = `/**\n * Shown since @since(9) of the design.\n * @since 1.4.0\n * @defaultValue "light"\n */\ntheme: string;`;
    const { code, errors, warnings } = expand(
      `${IMPORT}/** @codec(2) */\ninterface A {\n${field}\n}`
    );
    expect(errors).toEqual([]);
    // The one with a list may be meant.
    expect(warnings).toEqual([expect.stringMatching(/@since\(\.\.\.\) is ignored here/)]);
    expect(schemaIn(code, "ASchema").fields).toEqual([{ name: "theme", type: "string" }]);
  });

  it.each(["see @removed(3)", "mail @since(3)"])(
    "leave the text of a default alone: %s",
    (text) => {
      const { code, errors, warnings } = expand(
        `${IMPORT}/** @codec(3) */\ninterface A {\n/** @since(2) @defaultValue("${text}") */\na: string;\n}`
      );
      expect([...errors, ...warnings]).toEqual([]);
      const schema = schemaIn(code, "ASchema");
      expect(schema.fields).toEqual([{ name: "a", type: "string", since: 2, defaultValue: text }]);
      expect(runtime.createJsonCodec(schema).decodeAny('{"__v":3,"a":"kept"}')).toEqual({
        a: "kept",
      });
    }
  );

  it("report nothing about a library's own documentation", () => {
    const fields = [
      "/** @since 2 */\na: string;",
      "/** @defaultValue(none) */\nb?: string;",
      '/** @since("2.0") */\nc?: string;',
      "/** @since(1) @since(2) */\nd?: string;",
      "/** As of @since(2) */\ne?: string;",
      '/** @since(2) @defaultValue("x") */\nf: string;',
    ];
    const { code, errors, warnings } = expand(
      `${IMPORT}import type { Base } from "./lib";\n/** @codec(2) */\ninterface A extends Base {}`,
      { "lib.d.ts": `export interface Base {\n${fields.join("\n")}\n}` }
    );
    expect([...errors, ...warnings]).toEqual([]);
    expect(schemaIn(code, "ASchema").fields).toEqual([
      { name: "a", type: "string" },
      { name: "b", type: "string", optional: true },
      { name: "c", type: "string", optional: true },
      { name: "d", type: "string", optional: true, since: 1 },
      { name: "e", type: "string", optional: true },
      { name: "f", type: "string", since: 2, defaultValue: "x" },
    ]);
  });

  it("are a warning after a sentence on their line", () => {
    const { warnings } = expand(
      `${IMPORT}/** @codec(2) */\ninterface A {\n/** The address. @since(2) */\na?: string;\n}`
    );
    expect(warnings).toEqual([expect.stringMatching(/@since\(\.\.\.\) is ignored here/)]);
  });

  it.each(["/** @since 1.2.0 */", "/** @since 2 */", "/** @removed soon */"])(
    "are documentation on a type: %s",
    (tag) => {
      const { errors, warnings } = expand(`${IMPORT}${tag}\nexport interface A { a: string }`);
      expect([...errors, ...warnings]).toEqual([]);
    }
  );

  it("are an error on a type with a list", () => {
    const { errors } = expand(`${IMPORT}/** @since(2) */\nexport interface A { a: string }`);
    expect(errors).toEqual([expect.stringMatching(/only be applied to properties/)]);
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
    [
      "a name",
      "/** @since(V2) */\na?: string;",
      /`V2` isn't one\. Write the version as a number, such as @since\(2\)\.$/,
      /^V2$/,
    ],
    [
      "a name in a rename",
      "/** @renamed(2, old) */\na?: string;",
      /`old` isn't one\. Write .* such as @renamed\(2, "oldName"\)\.$/,
      /^old$/,
    ],
    ["a list with no end", "/** @since(2 */\na?: string;", /doesn't end/, /^@since/],
    [
      "a default to compute",
      "/** @defaultValue(new Date()) */\na?: string;",
      /codecSchema<T>/,
      /^new Date\(\)$/,
    ],
    ["no parentheses", "/** @since 2 */\na?: string;", /Write @since\(2\)/, /^@since 2/],
    ["no parentheses, before **/", "/** @since 2 **/\na?: string;", /@since\(2\)/, /^@since 2/],
    [
      "no parentheses, before a description",
      "/**\n * @since 2\n * The address.\n */\na?: string;",
      /Write @since\(2\)/,
      /^@since 2/,
    ],
    ["a string version", '/** @since("2") */\na?: string;', /numeric literal version/, /^@since/],
    ["half a rename", "/** @renamed(2) */\na?: string;", /string literal old name/, /^@renamed/],
    ["a version not reached", "/** @since(5) */\na?: string;", /@codec: field 'a'/, /a\?: string/],
  ])("report %s", (_, field, message, at) => {
    const found = expand(`${IMPORT}/** @codec(2) */\nclass A {\n${field}\n}`);
    expect(found.errors).toEqual([expect.stringMatching(message)]);
    expect(found.at[0]).toMatch(at);
  });

  it.each([
    ["an open backtick", "/** Written as `@since(2)`. */"],
    ["a reference", "/** @see @since(2) */"],
    [
      "an example in a comment above",
      "/**\n * ```ts\n * @since(2)\n * ```\n */\n/** The address. */",
    ],
    ["a comment above without a list", "/** @since 1.2.0 */\n/** The address. */"],
  ])("are not warned about in %s", (_, comment) => {
    const { errors, warnings } = expand(
      `${IMPORT}/** @codec(2) */\ninterface A {\n${comment}\na?: string;\n}`
    );
    expect([...errors, ...warnings]).toEqual([]);
  });

  it("are a warning in a comment above the last one", () => {
    const { code, warnings } = expand(
      `${IMPORT}/** @codec(2) */\ninterface A {\n/** @since(2) */\n/** @defaultValue("") */\na: string;\n}`
    );
    expect(warnings).toEqual([expect.stringMatching(/@since\(\.\.\.\) is ignored here.*the last/)]);
    expect(schemaIn(code, "ASchema").fields[0]).not.toHaveProperty("since");
  });

  it("report more than one @codec", () => {
    for (const marks of [
      "/**\n * @codec(1)\n * @codec(2)\n */",
      "/** @codec(1) */\n@codec(2)",
      "/** @codec(1) @codec(2) */",
      "@codec(1) @codec(2)",
    ]) {
      const { errors, code } = expand(`${IMPORT}${marks}\nclass A { a: string }`);
      expect(errors.length, marks).toBeGreaterThan(0);
      for (const error of errors) expect(error).toMatch(/'A' has more than one @codec/);
      expect(code).not.toContain("ASchema");
    }
  });
});

describe("a decorator with the name of an annotation", () => {
  // Not in a package of this repository: its files would count as typesugar's.
  const outside = (source: string) =>
    expand(source, { "own.ts": "export declare const own: any;" }, "/codec-own-decorators");
  const fields = "@since(2) a?: string;\n@since(3) b?: string;";
  const user = (codec: string) => `${codec}\nclass A {\n${fields}\n}`;

  it.each([
    ["declares", "function since(n: number): any { return () => n; }"],
    ["imports", `import { own as since } from "./own.js";`],
  ])("is the project's own where the file %s it", (_, own) => {
    const { code, errors } = outside(`${IMPORT}${own}\n${user("/** @codec(3) */")}`);
    expect(errors).toEqual([]);
    expect(code).toContain("@since(2)");
    // The decorators stay in the output, and would run here.
    const schema = schemaIn(code.replace(/@since\(\d\)/g, ""), "ASchema");
    const versions = schema.fields.map((f) => f.since);
    expect(versions).toEqual([undefined, undefined]);
  });

  it("is codec's without a declaration, and with an ambient one", () => {
    for (const declared of ["", "declare function since(n: number): any;\n"]) {
      const { code, errors } = outside(`${IMPORT}${declared}${user("/** @codec(3) */")}`);
      expect(errors).toEqual([]);
      expect(schemaIn(code, "ASchema").fields.map((f) => f.since)).toEqual([2, 3]);
    }
  });

  it("is @codec under the name that the file imports it by", () => {
    const own = `import { own as codec } from "./own.js";\n`;
    const beside = outside(`${IMPORT}${own}/** @codec(3) */\n@codec("mine")\nclass A { a = ""; }`);
    expect(beside.errors).toEqual([]);
    expect(beside.code).toContain("ASchema");

    const twice = outside(
      `import { codec as c } from "@typesugar/codec";\n@c(1) @c(2)\nclass A { a = ""; }`
    );
    expect(twice.errors.length).toBeGreaterThan(0);
    for (const error of twice.errors) expect(error).toMatch(/'A' has more than one @codec/);
    expect(twice.code).not.toContain("ASchema");
  });
});

describe("the version of @codec", () => {
  it.each([`/** @codec({ "version": 3 }) */`, `@codec({ "version": 3 })`, "/** @codec(3) */"])(
    "is read from %s",
    (mark) => {
      const { code, errors } = expand(`${IMPORT}${mark}\nclass A { a: string }`);
      expect(errors).toEqual([]);
      expect(schemaIn(code, "ASchema").version).toBe(3);
    }
  );

  it.each([
    ["/** @codec 2 */", /Write @codec\(2\)/],
    ["/** @codec v3 */", /Write @codec\(3\)/],
    ["/** @codec 2.0 */", /Write @codec\(2\)/],
    ["/** @codec: 3 */", /Write @codec\(3\)/],
    ["/** @codec version 3 */", /Write @codec\(3\)/],
    ["/** @codec 3 - the user */", /Write @codec\(3\)/],
    ["/** @codec 1.5 */", /Write the version in parentheses/],
    ["/**\n * @codec 3\n * The user.\n */", /Write @codec\(3\)/],
    ["/** @codec 3 **/", /Write @codec\(3\)/],
    [`/** @codec {format: "utf8", version: 3} */`, /Write @codec\(3\)/],
    ["/** @codec (V) */", /Write the version in parentheses, .* such as @codec\(1\)/],
    [`/** @codec {format: "json"} */`, /Write the version in parentheses, .* such as @codec\(1\)/],
    ["/** @codec {version: 3} */", /Write @codec\(3\)/],
    ["/** @codec [3] */", /Write @codec\(3\)/],
    ["/** @codec({ version: V }) */", /`V` isn't one\. Write the version as a number/],
    ["/** @codec({ version }) */", /isn't one\. Write the version as a number/],
    ["/** @codec({ version: 2, format: json }) */", /`json` isn't one\. .*"json" or "binary"\.$/],
    ["/** @codec({ version: 2 */", /doesn't end/],
    ["@codec({ version: 2, format: 'json' as const })", /must be the literal "json" or "binary"/],
    ["@codec({ version: 2, format: undefined })", /must be the literal "json" or "binary"/],
    ["@codec({ version: V })", /'version' must be an integer literal/],
    ["@codec({ version })", /with literal values/],
    ["@codec({ version: 2, format: F })", /'format' must be/],
    ["/** @codec(V) */", /`V` isn't one\. Write the version as a number, such as @codec\(3\)/],
  ])("is not guessed for %s", (mark, message) => {
    const { code, errors } = expand(`${IMPORT}${mark}\nclass A { a: string }`);
    expect(errors).toEqual([expect.stringMatching(message)]);
    expect(code).not.toContain("ASchema");
  });

  it.each([
    "",
    "for users",
    "versioned since 2",
    "version of the user",
    "via v2",
    "- the user",
    "{@link User}",
    "\n * 3 fields only.\n",
    "\n *\n * (see wire.md)\n",
    "\r\n * [spec](wire.md)\r\n",
  ])("is 1 where the tag has only words: @codec %s", (text) => {
    const { code, errors } = expand(`${IMPORT}/** @codec ${text} */\nclass A { a: string }`);
    expect(errors).toEqual([]);
    expect(schemaIn(code, "ASchema").version).toBe(1);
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

  it("has each default checked in the output too", () => {
    const outputErrors = (defaults: string) =>
      tscErrors(expand(source(`codecSchema<Settings>(3, ${defaults})`)).code);
    expect(outputErrors("{ theme, at: LATER }")).toEqual([]);
    expect(outputErrors("{ theme: theme === 'dark' ? 'light' : theme, at: LATER }")).toEqual([]);
    expect(outputErrors(`{ theme: "blue", at: LATER }`)).toEqual([
      expect.stringMatching(/^TS1360 .*"blue"/),
    ]);
    expect(outputErrors("{ theme: theme === 'dark' ? 'blue' : theme, at: LATER }")).toEqual([
      expect.stringMatching(/^TS1360 .*"blue"/),
    ]);
  });

  it("has an undefined default, which Partial allows, reported in the output", () => {
    const main = source("codecSchema<Settings>(3, { theme: undefined, at: LATER })");
    expect(tscErrors(main)).toEqual([]);
    expect(tscErrors(expand(main).code)).toEqual([expect.stringMatching(/^TS1360 .*undefined/)]);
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
