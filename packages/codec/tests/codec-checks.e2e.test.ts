/**
 * What `@codec` accepts, refuses and records, through the real transformer.
 * Every case is a file of one program.
 */
import { beforeAll, describe, expect, it } from "vitest";
import * as path from "path";
import * as ts from "typescript";
import "../src/macros.js";
import * as runtime from "../src/index.js";
// @ts-ignore -- load the transformer's built pipeline directly
import { TransformationPipeline } from "../../transformer/dist/pipeline.js";

const HEAD = `import { createJsonCodec } from "@typesugar/codec";\n`;

/** One class per field type: `[name, type, expected tag]`. */
const RESTORED: [string, string, string][] = [
  ["Text", "string", "string"],
  ["BrandedBigint", "bigint & { readonly __brand: 1 }", "bigint"],
  ["BrandedDate", "Date & { readonly __brand: 1 }", "date"],
  ["BrandedList", "string[] & { readonly __brand: 1 }", "array"],
  ["NullableDate", "Date | null", "date"],
  ["NullableBigint", "bigint | null | undefined", "bigint"],
  ["Mixed", "string | number | null", "unknown"],
  ["Enumeration", "Level", "number"],
  ["Nested", "{ at: string; tags: readonly string[]; pair: [number, boolean] }", "object"],
  ["Dictionary", "Record<string, { n: number }>", "object"],
  ["Recursive", "Tree", "object"],
  ["Loose", "any", "unknown"],
  ["AnyObject", "object", "object"],
  ["LibraryData", "PropertyKeyData", "object"],
  ["OptionalItem", "[number, string?]", "array"],
  ["OptionalItems", "[a: string, b?: { n: number }, ...rest: number[]]", "array"],
  ["SymbolBrand", "{ readonly [brand]: 1; n: number }", "object"],
];
const REFUSED: [string, string, string][] = [
  ["Tags", "Set<string>", "Set<string>"],
  ["Scores", "Map<string, number>", "Map<string, number>"],
  ["Bytes", "Uint8Array", "Uint8Array"],
  ["Dates", "Date[]", "Date"],
  ["NestedDate", "{ at: Date }", "Date"],
  ["DateOrText", "Date | string", "Date"],
  ["Bigints", "bigint[]", "bigint"],
  ["BigintOrNumber", "bigint | number", "bigint"],
  ["Callback", "() => void", "() => void"],
  ["MaybeCallback", "(() => void) | undefined", "() => void"],
  ["WithMethod", "{ n: number; total(): number }", "{ n: number; total(): number; }"],
  ["WithGetter", "Priced", "Priced"],
  ["WithPrivateName", "Secret", "Secret"],
  ["Failure", "Error", "Error"],
  ["OwnFailure", "ParseError", "ParseError"],
  ["CodedFailure", "Error & { code: string }", "Error & { code: string; }"],
  ["GenericFailure", "Wrapped<string>", "Wrapped<string>"],
  ["Pattern", "RegExp", "RegExp"],
  ["Sequence", "Iterable<string>", "Iterable<string>"],
  ["Gaps", "(string | undefined)[]", "string | undefined"],
  ["NestedPrivate", "{ inner: Hidden }", "Hidden"],
  ["GapInTuple", "[number, string | undefined]", "string | undefined"],
  ["OptionalDate", "[number, Date?]", "Date"],
  ["DictionaryOfDates", "Record<string, Date>", "Date"],
  ["DeepInTuple", "[string, { list: Set<number>[] }]", "Set<number>"],
];
const TYPES = `
declare const brand: unique symbol;
enum Level { Low, High }
interface Tree { value: number; children: Tree[] }
interface PropertyKeyData { key: string | number }
class Priced { cents = 0; get price() { return this.cents / 100; } }
class Secret { #key = 1; read() { return this.#key; } }
class ParseError extends Error { line = 0 }
class Wrapped<T> extends Error { inner!: T }
class Hidden { private key = 1; shown = this.key }
`;

const CASES: Record<string, string> = {
  restored:
    HEAD +
    TYPES +
    RESTORED.map(([n, t]) => `@codec(1) export class ${n} { value!: ${t} }`).join("\n") +
    `\nexport { ${RESTORED.map(([n]) => `${n}Schema`).join(", ")} };\n`,
  refused:
    HEAD +
    TYPES +
    REFUSED.map(([n, t]) => `@codec(1) export class ${n} { value!: ${t} }`).join("\n"),
  refusedOnlyWhenWritten: `${HEAD}
@codec(2) export class T { a!: string; @removed(2) old?: Set<string>; @removed(2) private gone?: string }
@codec({ version: 1, format: "binary" }) export class B { bytes!: Uint8Array }
export { TSchema, BSchema };
`,
  inherited: `${HEAD}
class Base { @since(2) @defaultValue("none") email!: string; @removed(2) legacy?: string }
@codec(2) export class User extends Base { @renamed(2, "nick") name!: string }
export { UserSchema };
`,
  base: `
const DEFAULTS = { tags: ["x"] };
export class Base {
  @since(2) @defaultValue("none") email!: string;
  @since(2) @defaultValue([1, "q", { deep: -42 }]) list!: unknown;
  @since(2) @defaultValue(new Date(7)) at!: Date;
}
export const NAME = "Ada";
export class ScopedBase { @since(2) @defaultValue(DEFAULTS.tags) tags!: string[] }
export class LocalNames {
  @since(2) @defaultValue((() => { const deep = 1; return { deep }; })()) made!: { deep: number };
  @since(2) @defaultValue((({ toFixed: f }) => typeof f)(1)) key!: string;
}
declare global { var __filename: string }
const make = <T>() => [] as T[];
export class PerFile { @since(2) @defaultValue(__filename) file!: string }
export class Instantiated { @since(2) @defaultValue((make<string>)()) list!: string[] }
import "@typesugar/codec";
`,
  inheritedFromAnotherFile: `${HEAD}import { Base } from "./__codec_base.js";
@codec(2) export class User extends Base { name!: string }
export { UserSchema };
`,
  inheritedScopedDefault: `${HEAD}import { ScopedBase } from "./__codec_base.js";
@codec(2) export class Post extends ScopedBase { title!: string }
`,
  inheritedShadowedDefault: `${HEAD}import { Base } from "./__codec_base.js";
class Date { constructor(readonly at: number) {} }
@codec(2) export class Entry extends Base { name!: string }
`,
  inheritedPerFile: `${HEAD}import { PerFile, Instantiated } from "./__codec_base.js";
@codec(2) export class A extends PerFile { name!: string }
@codec(2) export class B extends Instantiated { name!: string }
`,
  inheritedInnerName: `${HEAD}
const EMPTY = "outer";
class Named { @since(2) @defaultValue(EMPTY) name!: string }
@codec(2) export class Same extends Named { a!: string }
export function make() {
  const EMPTY = "inner";
  @codec(2) class Inner extends Named { a!: string }
  return [EMPTY, Inner] as const;
}
export { SameSchema };
`,
  inheritedNamedDefault: `${HEAD}import { NAME } from "./__codec_base.js";
export const EMPTY = "none";
const LIST = ["x"];
export { LIST };
class Named {
  @since(2) @defaultValue(EMPTY) email!: string;
  @since(2) @defaultValue({ EMPTY, LIST, NAME }) all!: unknown;
}
@codec(2) export class Same extends Named { a!: string }
export { SameSchema };
`,
  inheritedLocalNames: `${HEAD}import { LocalNames } from "./__codec_base.js";
@codec(2) export class Made extends LocalNames { name!: string }
export { MadeSchema };
`,
  nonPublic: `${HEAD}
@codec(1) export class Account {
  id!: number;
  private password!: string;
  protected salt!: string;
  #cache = 1;
  touch() { return this.#cache; }
}
export { AccountSchema };
`,
  underscores: `${HEAD}
@codec(1) export class Reply { __typename!: string; n!: number }
export { ReplySchema };
export const out = () => {
  const c = createJsonCodec<Reply>(ReplySchema);
  return c.decode(c.encode({ __typename: "Query", n: 1 }));
};
`,
  undefinedField: `${HEAD}
@codec(1) export class T { a!: string | undefined; b!: unknown; c!: string }
export { TSchema };
`,
  clash: `${HEAD}
const UserSchema = { mine: true };
@codec(1) export class User { a!: string }
export const out = () => UserSchema;
`,
  importClash: `import { defineSchema as PointSchema } from "@typesugar/codec";
@codec(1) export class Point { x!: number }
export const out = () => typeof PointSchema;
`,
  outerClash: `${HEAD}
const OuterSchema = "outer";
export function make() {
  @codec(1) class Outer { a!: string }
  return [OuterSchema, Outer] as const;
}
`,
  noClash: `${HEAD}
interface ThingSchema { a: string }
@codec(1) export class Thing implements ThingSchema { a!: string }
`,
  evolution: `${HEAD}
@codec(2)
export class T {
  @since(5) @defaultValue("") tooNew!: string;
  @since(2) noDefault!: string;
  @since(2) @defaultValue(undefined) undefinedDefault!: string;
  @removed(1) neverThere?: string;
  @renamed(1, "x") neverRenamed!: string;
  @renamed(2, "kept") moved!: string;
  kept!: string;
  @since(-1) negative!: string;
  @since(2) @defaultValue(-5n) dateFromBigint!: Date;
  @since(2) @defaultValue(\`5\`) bigintFromText!: bigint;
  @since(2) @defaultValue(null) fine!: string | null;
  @since(2) @defaultValue(0) total!: bigint;
  @since(2) @defaultValue(0n) goodTotal!: bigint;
  @since(2) @defaultValue(new Date(0)) goodDate!: Date;
}
`,
  reserved: `${HEAD}
@codec(1) export class T { __v!: number }
`,
};

const fileOf = (name: string) => path.resolve(__dirname, `../__codec_${name}.ts`);
const results = new Map<string, { code: string; errors: string[] }>();

beforeAll(() => {
  const files = new Map(Object.entries(CASES).map(([name, text]) => [fileOf(name), text]));
  const pipeline = new TransformationPipeline(
    {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      skipLibCheck: true,
      types: [],
      experimentalDecorators: true,
    },
    [...files.keys()],
    {
      readFile: (f: string) => files.get(f) ?? ts.sys.readFile(f),
      fileExists: (f: string) => files.has(f) || ts.sys.fileExists(f),
    }
  );
  for (const name of Object.keys(CASES)) {
    const r = pipeline.transform(fileOf(name));
    const errors = ((r.diagnostics ?? []) as any[])
      .filter((d) => d.severity === "error")
      .map((d) => String(d.message ?? d.messageText));
    results.set(name, { code: r.code, errors });
  }
});

function run(name: string, base: object = {}): Record<string, any> {
  const { code } = results.get(name)!;
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} as Record<string, any> };
  new Function("require", "module", "exports", js)(
    (id: string) => (id === "./__codec_base.js" ? base : runtime),
    mod,
    mod.exports
  );
  return mod.exports;
}
const errorsOf = (name: string) => results.get(name)!.errors;

describe("field types", () => {
  it("accepts what the JSON codec restores, with its type tag", () => {
    expect(errorsOf("restored")).toEqual([]);
    const m = run("restored");
    expect(RESTORED.map(([n]) => [n, m[`${n}Schema`].fields[0].type])).toEqual(
      RESTORED.map(([n, , tag]) => [n, tag])
    );
  });

  it("refuses what JSON loses, naming the type that is lost", () => {
    const errors = errorsOf("refused");
    expect(errors).toHaveLength(REFUSED.length);
    REFUSED.forEach(([name, , lost], i) => {
      expect(errors[i], name).toMatch(/field 'value' holds '.*', which JSON doesn't give back/);
      // Some TypeScript versions print a library type's default arguments too.
      expect(errors[i], name).toContain(`holds '${lost}`);
    });
  });

  it("ignores a field the current version doesn't write, and binary schemas", () => {
    expect(errorsOf("refusedOnlyWhenWritten")).toEqual([]);
  });

  it("marks a field optional when its type admits undefined", () => {
    expect(errorsOf("undefinedField")).toEqual([]);
    expect(run("undefinedField").TSchema.fields.map((f: any) => f.optional)).toEqual([
      true,
      true,
      undefined,
    ]);
  });
});

describe("which fields", () => {
  it("reads the annotations of inherited fields", () => {
    expect(errorsOf("inherited")).toEqual([]);
    const { UserSchema } = run("inherited");
    const c = runtime.createJsonCodec<any>(UserSchema);
    expect(c.decodeAny('{"nick":"Ada","legacy":"x"}')).toEqual({ name: "Ada", email: "none" });
  });

  it("copies an inherited default from another file", () => {
    expect(errorsOf("inheritedFromAnotherFile")).toEqual([]);
    const { UserSchema } = run("inheritedFromAnotherFile", { Base: class {} });
    const byName = new Map(UserSchema.fields.map((f: any) => [f.name, f.defaultValue]));
    expect(byName.get("email")).toBe("none");
    expect(byName.get("list")).toEqual([1, "q", { deep: -42 }]);
    expect(byName.get("at")).toEqual(new Date(7));
  });

  it("refuses an inherited default whose names differ here", () => {
    expect(errorsOf("inheritedScopedDefault")).toHaveLength(1);
    expect(errorsOf("inheritedScopedDefault")[0]).toContain("field 'tags' uses 'DEFAULTS'");
    expect(errorsOf("inheritedShadowedDefault")).toHaveLength(1);
    expect(errorsOf("inheritedShadowedDefault")[0]).toContain("field 'at' uses 'Date'");
    expect(errorsOf("inheritedPerFile")).toHaveLength(2);
    expect(errorsOf("inheritedPerFile")[0]).toContain("field 'file' uses '__filename'");
    expect(errorsOf("inheritedPerFile")[1]).toContain("field 'list' uses 'make'");
    expect(errorsOf("inheritedInnerName")).toHaveLength(1);
    expect(errorsOf("inheritedInnerName")[0]).toContain("field 'name' uses 'EMPTY'");
  });

  it("copies an inherited default that names constants of this file, exported or imported", () => {
    expect(errorsOf("inheritedNamedDefault")).toEqual([]);
    const { SameSchema } = run("inheritedNamedDefault", { NAME: "Ada" });
    const byName = new Map(SameSchema.fields.map((f: any) => [f.name, f.defaultValue]));
    expect(byName.get("email")).toBe("none");
    expect(byName.get("all")).toEqual({ EMPTY: "none", LIST: ["x"], NAME: "Ada" });
  });

  it("copies an inherited default that declares its own names", () => {
    expect(errorsOf("inheritedLocalNames")).toEqual([]);
    const { MadeSchema } = run("inheritedLocalNames", { LocalNames: class {} });
    expect(MadeSchema.fields.find((f: any) => f.name === "made").defaultValue).toEqual({ deep: 1 });
  });

  it("refuses private and protected fields, and leaves #names out", () => {
    const errors = errorsOf("nonPublic");
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain("non-public field 'password'");
    expect(errors[1]).toContain("non-public field 'salt'");
    expect(run("nonPublic").AccountSchema.fields.map((f: any) => f.name)).not.toContain("#cache");
  });

  it("keeps fields whose names start with two underscores", () => {
    expect(errorsOf("underscores")).toEqual([]);
    expect(run("underscores").out()).toEqual({ __typename: "Query", n: 1 });
  });
});

describe("the generated constant's name", () => {
  it("is refused when a value of that name is in scope", () => {
    for (const [name, constant] of [
      ["clash", "UserSchema"],
      ["importClash", "PointSchema"],
      ["outerClash", "OuterSchema"],
    ]) {
      expect(errorsOf(name)).toHaveLength(1);
      expect(errorsOf(name)[0]).toContain(`'${constant}', but that name is already in use here`);
    }
    expect(run("clash").out()).toEqual({ mine: true });
  });

  it("is allowed beside a type of that name", () => {
    expect(errorsOf("noClash")).toEqual([]);
  });
});

describe("evolution rules at build time", () => {
  it("reports each broken rule", () => {
    const errors = errorsOf("evolution");
    const about = (field: string) =>
      errors.filter((e) => e.includes(`field '${field}'`)).join("\n");
    expect(about("tooNew")).toContain("@since(5) exceeds current schema version 2");
    expect(about("noDefault")).toContain("must have a @defaultValue");
    expect(about("undefinedDefault")).toContain("must have a @defaultValue");
    expect(about("neverThere")).toContain("@removed(1) must be greater than @since(1)");
    expect(about("neverRenamed")).toContain("@renamed version must be an integer >= 2");
    expect(errors.join("\n")).toContain('two fields are named "kept" at version 1');
    expect(about("total")).toContain('@defaultValue of a "bigint" field must be a bigint');
    expect(about("negative")).toContain("@since version must be >= 1 and an integer, got -1");
    expect(about("dateFromBigint")).toContain('@defaultValue of a "date" field');
    expect(about("bigintFromText")).toContain('@defaultValue of a "bigint" field');
    expect(errors.join("\n")).not.toContain("Debug Failure");
    for (const field of ["fine", "goodTotal", "goodDate"]) expect(about(field)).toBe("");
  });

  it("reports the reserved name", () => {
    expect(errorsOf("reserved").join("\n")).toContain('"__v" is reserved');
  });
});
