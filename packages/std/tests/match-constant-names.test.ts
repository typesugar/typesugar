/**
 * A constant's name in a pattern (PEP-070 D8): it binds, as every name in a
 * pattern does, and TS9231 says so, in a `match()` chain and a `match: switch`. A template literal with nothing to
 * substitute is a literal in both forms. What the arms do is checked by running
 * them, and the offered fix by applying it.
 */
import { describe, expect, it } from "vitest";
import * as ts from "typescript";
import type { MacroDiagnostic } from "@typesugar/core";
import { transformAndRun } from "./match-exec-helpers.js";
import { sharedPipeline } from "./shared-pipeline.js";

const HEADER = `import { match } from "@typesugar/std";\nimport "@typesugar/std/syntax/match";\n`;
const file = new URL("./__match_constant_names.ts", import.meta.url).pathname;
const other = new URL("./__match_constants.ts", import.meta.url).pathname;
const OTHER = `export const ADMIN = "admin";\nexport let changing = "admin";\nexport enum Role { Admin = "admin", User = "user" }\nexport const BOSS = Role.Admin;\n`;

function diagnose(code: string): MacroDiagnostic[] {
  const files = new Map([
    [file, code],
    [other, OTHER],
  ]);
  const pipeline = sharedPipeline(files, file, {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    skipLibCheck: true,
    lib: ["lib.es2023.d.ts"],
  });
  return (pipeline.transform(file).diagnostics ?? []) as MacroDiagnostic[];
}

/** What TS9231 points at in `code`. */
function warned(code: string): string[] {
  const text = HEADER + code;
  return diagnose(text)
    .filter((d) => d.code === 9231)
    .map((d) => text.slice(d.start, d.start! + d.length!));
}

const arm = (pattern: string, before = "") =>
  `${before}\nexport const f = (x: unknown) => match(x).case(${pattern}).then(1).else(0);`;

describe("TS9231: a constant's name in a chain's pattern", () => {
  it("is reported where a const holds a literal, and the arm still binds", () => {
    const r = transformAndRun(`${HEADER}const ADMIN = "admin";
export const f = (role: string) => match(role).case(ADMIN).then("is " + ADMIN).else("no");`);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([
      expect.stringMatching(
        /'ADMIN' in this pattern is a new name.*\.case\(v\)\.if\(v === ADMIN\)/s
      ),
    ]);
    expect((r.exports.f as (role: string) => string)("guest")).toBe("is guest");
  });

  it.each([
    ["a number", `const N = -1;`],
    ["a boolean", `const N = true;`],
    ["a bigint", `const N = 1n;`],
    ["null", `const N = null;`],
    ["a template", "const N = `a`;"],
    ["a wider type", `const N: number = 10;`],
    ["a wider string", `const N: string = "a";`],
    ["a wider boolean", `const N: boolean = true;`],
    ["a wider false", `const N: boolean = false;`],
    ["a wider null", `const N: string | null = null;`],
    ["a wider negative number", `const N: number = -1;`],
    ["a wider bigint", `const N: bigint = 1n;`],
    ["a wider negative bigint", `const N: bigint = -1n;`],
    ["a wider template", "const N: string = `a`;"],
    ["a wider cast", `const N = ("a" as string);`],
    ["a wider <cast>", `const N = <string>"a";`],
    ["a wider satisfies", `const N: string = "a" satisfies string;`],
    ["a cast in a satisfies", `const N = ("a" as string) satisfies string;`],
    ["as const", `const N = "a" as const;`],
    ["a declared type", `declare const N: "a";`],
    ["an enum member", `enum E { A, B }\nconst N = E.A;`],
    ["a symbol", `const N = Symbol("n");`],
    ["a destructured field", `const { N } = { N: "a" } as const;`],
  ])("knows a const that holds %s", (_, declaration) => {
    expect(warned(arm("N", declaration))).toEqual(["N"]);
  });

  it.each([
    ["let", `let N = "a";`],
    ["a computed value", `const N = String(1);`],
    ["a union", `const N = Math.random() > 1 ? "a" : "b";`],
    ["an object", `const N = { a: 1 };`],
    ["a function", `function N() {}`],
    ["a type", `type N = "a";`],
    ["a wider computed value", `const N: string = String(1);`],
    ["any member of an enum", `enum E { A = "abc".length }\ndeclare const N: E;`],
    ["a field of a literal", `const { length: N } = "abc";`],
    ["nothing", ``],
  ])("says nothing about a name that is %s", (_, declaration) => {
    expect(warned(arm("N", declaration))).toEqual([]);
  });

  it("follows an import, and reads the declared type, not a narrowed one", () => {
    const from = `import { ADMIN as BOSS, changing } from "./__match_constants.js";`;
    expect(warned(arm("BOSS", from))).toEqual(["BOSS"]);
    expect(warned(arm("changing", from))).toEqual([]);
    expect(
      warned(`export function f(x: unknown, k: "a" | "b") {
  const kind: "a" | "b" = k;
  if (kind === "a") return match(x).case(kind).then(kind).else(0);
}`)
    ).toEqual([]);
  });

  it("looks inside a pattern, where a name is written as a value", () => {
    const consts = `const A = 1;\nconst B = 2;\nconst rest = 3;`;
    expect(warned(arm("{ a: A, b: { c: B } }", consts))).toEqual(["A", "B"]);
    expect(warned(arm("[A, _, B]", consts))).toEqual(["A", "B"]);
    expect(warned(arm("Number(A)", consts))).toEqual(["A"]);
    expect(warned(arm("{ A, B, ...rest }", consts))).toEqual([]);
    expect(warned(arm("[_, ...rest]", consts))).toEqual([]);
    expect(warned(arm("[_, ...[A, { b: B }]]", consts))).toEqual(["A", "B"]);
  });

  it("is only about a value that can equal the constant", () => {
    const at = (type: string, pattern: string) =>
      warned(`const id = "main";
const wide: string = "main";
const n = 1;
enum E { A = 1, B }
const inEnum = E.A;
enum S { A = "main", B = "b" }
class P { constructor(readonly name: string) {} }
type Shape = { kind: "a"; id: number } | { kind: "b"; id: string; at: [string, number] };
export const f = <T extends string, N extends number, U>(x: ${type}) => match(x).case(${pattern}).then(1).else(0);`);
    for (const [type, pattern] of [
      ["number", "id"],
      ["boolean | null", "id"],
      ['"admin" | "user"', "id"],
      ['"admin" | "user"', "wide"],
      ["N", "id"],
      ["number & { brand: 1 }", "id"],
      ["{ b: 1 } & { c: 2 }", "id"],
      ["{ a: number }", "{ a: id }"],
      ["{ a: number }", '{ "a": id }'],
      ["Record<string, number>", "{ a: id }"],
      ["number[]", "[..._, id]"],
      ["Date", "Date(id)"],
      ["string | number", "Number(id)"],
      ["P | string", "P(id)"],
      ["unknown", "Error(id)"],
      ["E.B", "inEnum"],
      ["{ a: { b: number }[] }", "{ a: [{ b: id }] }"],
      ["[string, number]", "[n, id]"],
      ["Shape", "{ at: [n, id] }"],
    ]) {
      expect(at(type, pattern), `${type}: ${pattern}`).toEqual([]);
    }
    for (const [type, pattern] of [
      ["string", "id"],
      ["number | string", "id"],
      ["any", "id"],
      ["{}", "id"],
      ["T", "id"],
      ["U", "id"],
      ["U | null", "id"],
      ["{ a: U }", "{ a: id }"],
      ["U[]", "[id]"],
      ["U[keyof U]", "id"],
      ["string & { brand: 1 }", "id"],
      ["`${string}n`", "id"],
      ["Record<string, string> | { a: boolean }", "{ a: id }"],
      ["string | Date", "String(id)"],
      ["unknown", "String(id)"],
      ["{}", "String(id)"],
      ["U | null", "String(id)"],
      ["S", "id"],
      ["S.A | number", "id"],
      ["{ r: S }", "{ r: id }"],
      ["S & { brand: 1 }", "id"],
      ['"main" | "user"', "id"],
      ["Shape", "{ id: id }"],
      ["Shape", "{ kind: _, at: [id, _] }"],
      ["{ a?: string }", "{ a: id }"],
      ["string[]", "[_, id]"],
      ["[number, number, string]", "[...most, id]"],
      ["{ b: string }[]", "[{ b: id }]"],
      ["{ a: unknown } | { a: { b: 1 } }", "{ a: { b: id } }"],
      ["Map<string, number>", "{ missing: id }"],
    ]) {
      expect(at(type, pattern), `${type}: ${pattern}`).toEqual(["id"]);
    }
    expect(at('"main" | "user"', "wide")).toEqual(["wide"]);
    for (const type of ["E", "1 | 2", "number"]) {
      expect(at(type, "inEnum"), type).toEqual(["inEnum"]);
    }
  });

  it("knows what an extractor takes out", () => {
    const at = (type: string, pattern: string) =>
      warned(`import { type Option, type Either, Some, Right } from "@typesugar/fp";
const id = "main";
export const f = (x: ${type}) => match(x).case(${pattern}).then(1).else(0);`);
    expect(at("Option<number>", "Some(id)")).toEqual([]);
    expect(at("Option<{ a: number }>", "Some({ a: id })")).toEqual([]);
    expect(at("Either<string, number>", "Right(id)")).toEqual([]);
    expect(at("Option<string>", "Some(id)")).toEqual(["id"]);
    expect(at("Either<number, string>", "Right(id)")).toEqual(["id"]);
    expect(at("any", "Some(id)")).toEqual(["id"]);
    expect(at("Either<string, any> | Either<string, number>", "Right(id)")).toEqual(["id"]);
  });

  it("is not about a name that the arm's guard reads", () => {
    const chain = (guard: string) => `const n = 0;
const big = (o: { n: number }) => o.n > 5;
export const f = (x: number, o: { n: number }) => match(x).case(n).if(${guard}).then("big " + n).else("small");`;
    for (const guard of ["n", "n > 5", "x > 1 && (n + 1) * 2 > 5", "big({ n })"]) {
      expect(warned(chain(guard)), guard).toEqual([]);
    }
    expect(warned(chain("big({ n: x })"))).toEqual(["n"]);
    expect(warned(chain("o.n > x"))).toEqual(["n"]);
  });

  it("is not about the constant that the match gives its value to", () => {
    expect(
      warned(
        `export const ok = match({ k: 1 } as { k: unknown }).case({ k: ok }).then(true).else(true);`
      )
    ).toEqual([]);
    expect(
      warned(`export const { ok }: { ok: true } = match({ k: 1 } as { k: unknown })
  .case({ k: ok }).then({ ok: true })
  .else({ ok: true });`)
    ).toEqual([]);
  });

  it("is not about a constant that has no value yet", () => {
    const MATCH = `match(x).case({ n: LIMIT }).then(1).else(0)`;
    const LIMIT = "const LIMIT = 3;";
    const inF = (body: string) => `export function f(x: { n: number }) { ${body} }`;
    expect(warned(inF(`${LIMIT} return ${MATCH};`))).toEqual(["LIMIT"]);
    expect(warned(inF(`const r = ${MATCH}; ${LIMIT} return r + LIMIT;`))).toEqual([]);
    // A function is called later, when it has one.
    expect(warned(`${inF(`return ${MATCH};`)}\n${LIMIT}`)).toEqual(["LIMIT"]);
    // The cases of a switch are one scope.
    const inSwitch = (first: string, second: string) =>
      inF(`switch (x.n) { case 1: ${first} default: ${second} }`);
    expect(warned(inSwitch(`${LIMIT} return LIMIT;`, `return ${MATCH};`))).toEqual([]);
    expect(warned(inSwitch(`${LIMIT} return ${MATCH};`, `return 0;`))).toEqual(["LIMIT"]);
  });

  it("leaves what is compared alone: an enum member, a field of an object, _", () => {
    expect(
      warned(arm("Role.Admin", `import { Role } from "./__match_constants.js";\nconst _ = 1;`))
    ).toEqual([]);
    expect(warned(arm("{ k: K.a, z: _ }", `const K = { a: 1 } as const;\nconst _ = 1;`))).toEqual(
      []
    );
  });
});

/** The source with the fix, which has no diagnostics. */
function fixed(code: string): string {
  const text = HEADER + code;
  const found = diagnose(text).filter((d) => d.code === 9231);
  const fixes = found.flatMap((d) => d.data?.fixes ?? []);
  expect(fixes).toHaveLength(1);
  expect(fixes[0]).toMatchObject({ id: "compare-with-constant", preferred: true, safe: false });
  let out = text;
  for (const e of [...fixes[0].edits].sort((a, b) => b.start - a.start || b.end - a.end)) {
    out = out.slice(0, e.start) + e.newText + out.slice(e.end);
  }
  expect(diagnose(out).map((d) => d.message)).toEqual([]);
  return out;
}

describe("TS9231 in a match: switch", () => {
  const CONSTS = `const ADMIN = "admin";\nconst ONE = 1;\n`;
  /** A switch whose first case is `label`. */
  const inSwitch = (label: string, type = "any", rest = "default: return 0;") =>
    `${CONSTS}export function f(x: ${type}) {
  match: switch (x) {
    case ${label}: return 1;
    ${rest}
  }
}`;

  it("is reported for a name inside a pattern, which still binds", () => {
    const r = transformAndRun(HEADER + inSwitch("{ role: ADMIN }", "{ role: string }"));
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([
      expect.stringMatching(
        /'ADMIN' in this pattern is a new name.*: case \{ role: v \} && v === ADMIN:$/s
      ),
    ]);
    expect((r.exports.f as (x: unknown) => number)({ role: "guest" })).toBe(1);
  });

  it("says nothing about a name that is compared, or is meant to bind", () => {
    for (const label of [
      "ADMIN",
      "(ADMIN)",
      "{ ADMIN }",
      "{ tags: [_, ...ONE] }",
      "{ role: ADMIN } && ADMIN.length > 5",
      "{ role: ADMIN } && x.ok && ADMIN.length > 5",
    ]) {
      expect(warned(inSwitch(label)), label).toEqual([]);
    }
    expect(warned(inSwitch("{ role: ADMIN }", "{ role: number }"))).toEqual([]);
  });

  it("says nothing about a constant that another case declares", () => {
    const label = "{ kind: 1, n: total }";
    for (const rest of [
      "default: const total = 0; return total;",
      "case { kind: 2 }: const total = 0; return total;\n    default: return 0;",
    ]) {
      expect(warned(inSwitch(label, "{ kind: number; n: number }", rest)), rest).toEqual([]);
    }
    expect(warned(`const total = 0;\n${inSwitch(label)}`)).toEqual(["total"]);
  });

  it("knows what an extractor takes out", () => {
    const IMPORT = `import { Some, None, type Option } from "@typesugar/fp";\n`;
    const of = (label: string, type: string) => warned(IMPORT + inSwitch(label, type));
    expect(of("Some(ADMIN)", "Option<string>")).toEqual(["ADMIN"]);
    expect(of("Some(ADMIN)", "Option<number>")).toEqual([]);
    expect(of("{ o: None }", "{ o: Option<string> }")).toEqual([]);
  });

  it.each([
    ["{ role: ADMIN }", "case { role: v } && v === ADMIN:"],
    ["{ role: ADMIN, n: ONE }", "case { role: v, n: v2 } && v === ADMIN && v2 === ONE:"],
    ["{ role: ADMIN } && x.ok", "case { role: v } && v === ADMIN && x.ok:"],
    ["{ role: ADMIN } && (x.a || x.b)", "case { role: v } && v === ADMIN && (x.a || x.b):"],
    ["({ role: ADMIN }) && x.ok", "case ({ role: v } && v === ADMIN) && x.ok:"],
    ["{ tags: [ADMIN, v] }", "case { tags: [v2, v] } && v2 === ADMIN:"],
  ])("compares: case %s", (label, expected) => {
    expect(diagnose(HEADER + inSwitch(label))[0].message).toContain(expected);
    const out = fixed(inSwitch(label));
    expect(out).toContain(expected);
    const f = transformAndRun(out).exports.f as (x: unknown) => number;
    const user = (role: string) => ({ role, n: 1, tags: [role, 2], ok: true, a: false, b: true });
    expect([f(user("admin")), f(user("guest"))]).toEqual([1, 0]);
  });

  it("writes the literal where the type lists it", () => {
    const out = fixed(
      inSwitch(
        "{ role: ADMIN }",
        `{ role: "admin" } | { role: "user" }`,
        `case { role: "user" }: return 2;`
      )
    );
    expect(out).toContain('case { role: "admin" }: return 1;');
    const f = transformAndRun(out).exports.f as (x: unknown) => number;
    expect([f({ role: "admin" }), f({ role: "user" })]).toEqual([1, 2]);
  });

  it("asks for a fallback when the switch has none, or one that only throws", () => {
    const help = (rest: string) =>
      diagnose(HEADER + inSwitch("{ role: ADMIN }", "{ role: string }", rest)).find(
        (d) => d.code === 9231
      )!.message;
    const NEEDED =
      "An arm with a guard covers no value, so this match may need a default: that doesn't throw";
    expect(help("")).toContain(NEEDED);
    expect(help(`default: throw new Error("no");`)).toContain(NEEDED);
    expect(help("default: return 0;")).not.toContain("may need");
  });

  it("says why a case without statements can't bind", () => {
    const found = diagnose(
      HEADER + inSwitch("{ role: ADMIN }:\n    case { role: _ }", "{ role: string }")
    );
    expect(found.map((d) => d.code)).toContain(9231);
  });

  it("shows the form alone for a case of several lines", () => {
    const [{ message }] = diagnose(
      HEADER + inSwitch("{\n  // the role\n  role: ADMIN,\n  n: _ }", "any")
    );
    expect(message).toContain("case { field: v } && v === ADMIN:");
    expect(message).not.toContain("the role");
    const [literal] = diagnose(
      HEADER +
        inSwitch(
          "{\n  role: ADMIN }",
          `{ role: "admin" | "user" }`,
          `case { role: "user" }: return 2;`
        )
    );
    expect(literal.message).toContain('write its value: case { field: "admin" }:');
  });
});

describe("the comparison that TS9231 offers", () => {
  it.each([
    ["ADMIN", "", ".case(v).if(v === ADMIN)"],
    ["{ role: ADMIN, id }", "", ".case({ role: v, id }).if(v === ADMIN)"],
    ["{ role: ADMIN, n: ONE }", "", ".case({ role: v, n: v2 }).if(v === ADMIN && v2 === ONE)"],
    ["{ role: ADMIN, id }", ".if(id > 1)", ".case({ role: v, id }).if(v === ADMIN && id > 1)"],
    ["{ role: ADMIN, id }", ".if(id > 1 || id < 0)", ".if(v === ADMIN && (id > 1 || id < 0))"],
    [
      "{ role: ADMIN, id }",
      ".if(id ? 1 : id)",
      ".case({ role: v, id }).if(v === ADMIN && (id ? 1 : id))",
    ],
    ["{ role: ADMIN }", ".as(whole)", ".case({ role: v }).if(v === ADMIN).as(whole)"],
    ["{ role: ADMIN, v }", "", ".case({ role: v2, v }).if(v2 === ADMIN)"],
    ["{ role: ADMIN, v2: ONE }", "", ".case({ role: v, v2: v3 }).if(v === ADMIN && v3 === ONE)"],
  ])("turns .case(%s)%s into %s", (pattern, links, expected) => {
    const out = fixed(`const ADMIN = "admin";
const ONE = 1;
export const f = (x: any) => match(x).case(${pattern})${links}.then(1).else(0);`);
    expect(out).toContain(expected);
    expect(out).toContain(".then(1).else(0)");
  });

  it("doesn't name the value after something else in scope", () => {
    const out = fixed(`const ADMIN = "admin";
export const v = 5;
export const f = (x: unknown) => match(x).case(ADMIN).then(1).else(0);`);
    expect(out).toContain(".case(v2).if(v2 === ADMIN)");
  });

  it.each([
    ["a string", '"admin" | "user"', `"admin"`, "ADMIN", `"admin"`, ["user", "admin"]],
    ["a number", "1 | -1", `-1`, "ADMIN", `-1`, [1, -1]],
    ["a boolean", "boolean", `true`, "ADMIN", `true`, [false, true]],
    ["null", '"user" | null', `null`, "ADMIN", `null`, ["user", null]],
    ["undefined", '"user" | undefined', `undefined`, "ADMIN", `undefined`, ["user", undefined]],
    ["a wider const", '"admin" | "user"', `<string>"admin"`, "ADMIN", `"admin"`, ["user", "admin"]],
  ])(
    "writes the literal where the type lists the values: %s",
    (_, type, value, pattern, literal, [first, second]) => {
      const source = `const ADMIN = ${value};
export const f = (x: ${type}) => match(x).case(${JSON.stringify(first)}).then("first").case(${pattern}).then("second");`;
      const [{ message }] = diagnose(HEADER + source);
      expect(message).toContain(`To compare with ADMIN, write its value: .case(${literal})`);
      expect(message).not.toContain(".else()");
      const f = transformAndRun(fixed(source)).exports.f as (x: unknown) => string;
      expect([f(first), f(second)]).toEqual(["first", "second"]);
    }
  );

  it("writes the member of an enum that is in scope, and a guard for what no pattern can say", () => {
    const at = (declarations: string, type: string) =>
      fixed(`${declarations}
export const f = (x: ${type}) => match(x).case(N).then(1).else(0);`);
    expect(at(`enum E { A, B }\nconst N = E.A;`, "E")).toContain(".case(E.A).then(1)");
    expect(at(`namespace M { export enum E { A, B } }\nconst N = M.E.A;`, "M.E")).toContain(
      ".case(M.E.A).then(1)"
    );
    expect(at(`enum E { "a b", B }\nconst N = E["a b"];`, "E")).toContain(".case(v).if(v === N)");
    expect(at(`enum S { A = "a", B = "b" }\nconst N = "a";`, "S")).toContain('.case("a").then(1)');
    expect(at(`const N = 2n;`, "1n | 2n")).toContain(".case(v).if(v === N)");
    expect(at(`const N = -2n;`, "1n | -2n")).toContain(".case(v).if(v === N)");
  });

  it.each([
    [`import { Role, BOSS } from "./__match_constants.js";`, "Role", "Role.Admin"],
    [`import { Role as R, BOSS } from "./__match_constants.js";`, "R", "R.Admin"],
    [
      `import * as C from "./__match_constants.js";\nconst BOSS = C.Role.Admin;`,
      "C.Role",
      "C.Role.Admin",
    ],
    [`import { type Role, BOSS } from "./__match_constants.js";`, "Role", undefined],
    [
      `import type { Role } from "./__match_constants.js";\nimport { BOSS } from "./__match_constants.js";`,
      "Role",
      undefined,
    ],
    [
      `import type * as C from "./__match_constants.js";\nimport { BOSS } from "./__match_constants.js";`,
      "C.Role",
      undefined,
    ],
    [`import { Role, BOSS } from "./__match_constants.js";`, "Role, Role: unknown", undefined],
  ])("writes an enum's member only where the enum is a value: %s %s", (imports, type, member) => {
    const out = fixed(`${imports}
export const f = (x: ${type}) => match(x).case(BOSS).then(1).else(0);`);
    expect(out).toContain(member ? `.case(${member}).then(1)` : ".case(v).if(v === BOSS).then(1)");
  });

  it("writes an enum's member only where its name still means that enum", () => {
    const out = fixed(`import { Role, BOSS } from "./__match_constants.js";
export function f(x: Role) {
  function Role() {}
  Role.Admin = "x";
  return [Role, match(x).case(BOSS).then(1).else(0)];
}`);
    expect(out).toContain(".case(v).if(v === BOSS).then(1)");
  });

  it("writes the literal where the type lists it beside types with more values", () => {
    const out = fixed(`const NONE = null;
export const f = (x: string | null) => match(x).case(NONE).then(0).case(s).then(s.length);`);
    expect(out).toContain(".case(null).then(0)");
    const { f } = transformAndRun(out).exports as { f: (x: string | null) => number };
    expect([f(null), f("abc")]).toEqual([0, 3]);
    const other = `const N = "a";
export const f = (x: string | null) => match(x).case(N).then(1).else(0);`;
    expect(fixed(other)).toContain(".case(v).if(v === N)");
  });

  it("writes a literal and a guard in one arm", () => {
    const out = fixed(`const ADMIN = "admin";
const ONE = 1;
type U = { role: "admin" | "user"; n: number };
export const f = (x: U) => match(x).case({ role: ADMIN, n: ONE }).if(x.n > 0).then(1).else(0);`);
    expect(out).toContain('.case({ role: "admin", n: v }).if(v === ONE && x.n > 0)');
  });

  it("asks for a fallback when the match has none", () => {
    const help = (end: string) =>
      diagnose(`${HEADER}const ADMIN = "admin";
export const f = (x: string) => match(x).case(ADMIN).then(1)${end};`).map((d) => d.message)[0];
    expect(help("")).toContain(
      ".case(v).if(v === ADMIN). An arm with a guard covers no value, so this match may need .else()"
    );
    expect(help(".else(0)")).not.toContain("may need .else()");
  });

  it("compares when it runs", () => {
    const out = fixed(`const ADMIN = "admin";
export const f = (u: { role: string; id: number }) => match(u)
  .case({ role: ADMIN, id })
  .if(id > 1 || id < 0)
  .then("admin " + id)
  .else("no");`);
    const { exports, runError } = transformAndRun(out);
    expect(runError).toBeUndefined();
    const f = exports.f as (u: unknown) => string;
    expect([
      f({ role: "admin", id: 2 }),
      f({ role: "admin", id: 1 }),
      f({ role: "guest", id: 2 }),
    ]).toEqual(["admin 2", "no", "no"]);
  });

  it("shows the arm in the message, or the form alone when the arm is long or has several lines", () => {
    const help = (pattern: string) =>
      diagnose(HEADER + arm(pattern, `const ADMIN = "admin";`)).map((d) => d.message)[0];
    expect(help(`{ role: ADMIN, t: "a  b" }`)).toContain(
      `.case({ role: v, t: "a  b" }).if(v === ADMIN)`
    );
    const lines = help("{\n    role: ADMIN, // the role\n    id,\n  }");
    expect(lines).toContain(".case(v).if(v === ADMIN)");
    expect(lines).not.toContain("the role");
    const named = diagnose(`${HEADER}const v = "admin";
export const f = (x: unknown) => match(x).case({\n  role: v,\n}).then(1).else(0);`);
    expect(named[0].message).toContain(".case(v2).if(v2 === v)");
    const long = help(`{ role: ADMIN, ${"field: _, ".repeat(12)} }`);
    expect(long).toContain(".case(v).if(v === ADMIN)");
    expect(long).not.toContain("field");
  });
});

describe("a template literal with no substitutions", () => {
  const TYPE = `type S = { kind: "a"; n: number } | { kind: "b" };\n`;

  it("is compared, and counts as the value it stands for", () => {
    const r = transformAndRun(`${HEADER}${TYPE}
export const f = (x: "a" | "b") => match(x).case(\`a\`).then(1).case(\`b\`).then(2);
export const g = (s: S) => match(s).case({ kind: \`a\`, n }).then(n).case({ kind: \`b\` }).then(0);
export const h = (x: unknown) => match(x).case([\`a\`, y]).then(y).case(\`it's "\\n\`).or(\`c\`).then("s").else("-");
export function sw(s: S): number { match: switch (s) { case { kind: \`a\`, n }: return n; case { kind: \`b\` }: return 0; } }`);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    const { f, g, h, sw } = r.exports as Record<string, (x: unknown) => unknown>;
    expect([f("a"), f("b")]).toEqual([1, 2]);
    for (const s of [g, sw]) expect([s({ kind: "a", n: 7 }), s({ kind: "b" })]).toEqual([7, 0]);
    expect([h(["a", 3]), h("it's \"\n"), h("c"), h(["b", 3])]).toEqual([3, "s", "s", "-"]);
  });

  it("reports what is missing, and an arm that repeats a string", () => {
    const messages = (chain: string) =>
      diagnose(`${HEADER}export const f = (x: "a" | "b") => ${chain};`).map((d) => d.message);
    expect(messages("match(x).case(`a`).then(1)")).toEqual([
      expect.stringContaining('missing cases: "b"'),
    ]);
    const repeated = messages('match(x).case("a").then(1).case("a").then(2).case("b").then(3)');
    expect(repeated).toHaveLength(1);
    expect(messages('match(x).case("a").then(1).case(`a`).then(2).case("b").then(3)')).toEqual(
      repeated
    );
  });

  it("is one of the arms of a switch when there are many", () => {
    const arms = [..."abcdefgh"].map((c) => `.case(\`${c}\`).then("${c}!")`).join("");
    const r = transformAndRun(
      `${HEADER}export const f = (x: string) => match(x)${arms}.else("other");`
    );
    expect(r.errors).toEqual([]);
    expect(r.code).toContain("switch (");
    const f = r.exports.f as (x: string) => string;
    expect([f("a"), f("h"), f("z")]).toEqual(["a!", "h!", "other"]);
  });

  it("is not a pattern when it has some", () => {
    const [message, ...more] = diagnose(
      `${HEADER}export const f = (x: string, n: number) => match(x).case(\`a\${n}\`).then(1).else(0);`
    ).map((d) => d.message);
    expect(message).toContain("unsupported pattern");
    expect(more).toEqual([]);
  });
});
