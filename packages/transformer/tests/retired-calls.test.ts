/**
 * TS9232 for a decorator that a function call replaces: `@mock`, `@testCases`,
 * `@layer`, `@laws` and `@verifyLaws`.
 */
import { describe, expect, it } from "vitest";
import { applyEdits } from "../src/fix.js";
import { check, fixed, transform, unfixed } from "./retired-form-harness.js";

/** The only report of `code`, and `code` with its fix, which a person has to look at. */
function offered(code: string) {
  const { retired } = transform(code);
  expect(retired).toHaveLength(1);
  const { message, help, fixes } = retired[0].data!;
  expect(fixes.map((f) => [f.preferred, f.safe])).toEqual([[true, false]]);
  return { message, help, text: applyEdits(code, fixes[0].edits) };
}

describe("@mock", () => {
  const MOCK = `import { mock } from "@typesugar/testing";\n`;
  const USERS = "interface Users {\n  get(id: string): string;\n}";
  const report = (statement: string) => `\`@mock\` is a retired form: write \`${statement}\``;

  it("is a const after the type", () => {
    const statement = "const mockUsers = mock<Users>();";
    const use = "export const a = mockUsers.get;\n";
    check(
      `${MOCK}@mock\nexport ${USERS} // for tests\n${use}`,
      [report(statement)],
      `${MOCK}export ${USERS} // for tests\n${statement}\n${use}`
    );
  });

  it("keeps its own name, the import's and the indent, on a class too", () => {
    const code = (before: string, after: string) =>
      `import { mock as m } from "@typesugar/testing";\nexport function f() {\n  ${before}class Users {\n    get() {}\n  }${after}\n  return db;\n}\n`;
    const statement = "const db = m<Users>();";
    check(code(`@m("db") `, ""), [report(statement)], code("", `\n  ${statement}`));
  });

  it("of a generic type is one to look at", () => {
    const type = "interface Repo<T> { get(id: string): T }";
    const statement = "const mockRepo = mock<Repo<any>>();";
    const { message, help, text } = offered(`${MOCK}@mock\n${type}\n`);
    expect(message).toBe(report(statement));
    expect(help).toBe(`Delete \`@mock\`, and write \`${statement}\` where the mock is used.`);
    expect(text).toBe(`${MOCK}${type}\n${statement}\n`);
  });

  it("as a tag, or with a comment, has no fix", () => {
    const message = report("const mockUsers = mock<Users>();");
    unfixed(`${MOCK}/** @mock */\n${USERS}\n`, message);
    unfixed(`${MOCK}@mock // why\n${USERS}\n`, message);
  });
});

describe("@testCases", () => {
  const CASES = `import { testCases } from "@typesugar/testing";\n`;
  const message = (name: string) =>
    `\`@testCases\` is a retired form: write \`testCases(${name}, [[…], […]])\` after the function`;
  /** The values in the tests' titles. */
  const labels = (code: string) => transform(code).code.match(/input=.*?\}/g);

  it("is a call after the function, with the arguments of each case", () => {
    const test = `function isBlank(input: string, expected: { blank: boolean }): void {
  if ((input.trim() === "") !== expected.blank) throw new Error(input);
}`;
    const before = `${CASES}@testCases([
  { input: "", expected: { blank: true } },
  { input: 'a', expected: { blank: false } },
])
${test}
`;
    const { retired } = transform(before);
    expect(retired.map((d) => d.data!.message)).toEqual([message("isBlank")]);
    const [fix] = retired[0].data!.fixes;
    expect(fix).toMatchObject({ preferred: true, safe: true });
    const after = applyEdits(before, fix.edits);
    expect(after).toBe(`${CASES}${test}
testCases(isBlank, [
    ["", { blank: true }],
    ['a', { blank: false }]
]);
`);
    expect(transform(after).others).toEqual([]);
    expect(transform(after).retired).toEqual([]);
    expect(labels(before)).toHaveLength(2);
    expect(labels(after)).toEqual(labels(before));
  });

  it.each(["[1, 2]", "[[-1], []]", "{ b: [true, null] }"])("passes %s as it is", (value) => {
    const test = `function t(a: unknown): void { void a; }`;
    const { text } = fixed(`${CASES}@testCases([{ a: ${value} }])\n${test}\n`);
    expect(text).toBe(`${CASES}${test}\ntestCases(t, [\n    [${value}]\n]);\n`);
  });

  it("keeps the text of a value, where the function is indented", () => {
    const code = (before: string, after: string) =>
      `${CASES}export function suite() {\n  ${before}async function t(a: string) { await a; }${after}\n}\n`;
    const value = "`one\n  two`";
    const { retired } = transform(code(`@testCases([{ a: ${value} }])\n  `, ""));
    const [fix] = retired[0].data!.fixes;
    expect(fix.safe).toBe(true);
    expect(applyEdits(code(`@testCases([{ a: ${value} }])\n  `, ""), fix.edits)).toBe(
      code("", `\n  testCases(t, [\n    [${value}]\n]);`)
    );
    const [plain] = transform(code(`@testCases([{ a: "" }])\n  `, "")).retired[0].data!.fixes;
    expect(applyEdits(code(`@testCases([{ a: "" }])\n  `, ""), plain.edits)).toBe(
      code("", `\n  testCases(t, [\n      [""]\n  ]);`)
    );
  });

  it.each([
    ["a value that is computed", "a: number", "{ a: Date.now() }", "[Date.now()]"],
    [
      "values in another order than the parameters",
      "a: number, b: number",
      "{ b: 1, a: 2 }",
      "[2, 1]",
    ],
    ["a value of another type", "a: 1 | 2", "{ a: 3 }", "[3]"],
    ["a value that prints in another way", "a: number[]", "{ a: [1,2] }", "[[1, 2]]"],
    ["undefined for a default", "a: number | undefined = 5", "{ a: undefined }", "[undefined]"],
    [
      "a result, which the call looks at",
      "a: number",
      "{ a: 1 }",
      "[1]",
      "boolean { return a > 1; }",
    ],
  ])("with %s is one to look at", (_, parameters, testCase, list, rest = "void { void a; }") => {
    const test = `function t(${parameters}): ${rest}\n`;
    const { help, text } = offered(`${CASES}@testCases([${testCase}])\n${test}`);
    expect(help).toMatch(
      /^Each case lists the function's arguments, in the order of its parameters/
    );
    expect(text).toBe(`${CASES}${test.trimEnd()}\ntestCases(t, [\n    ${list}\n]);\n`);
  });

  it.each([
    ["a parameter left out", "a: number, b?: number", "{ a: 1 }"],
    ["a name that is no parameter", "a: number", "{ a: 1, why: 2 }"],
    ["a pattern", "{ a }: { a: number }", "{ a: 1 }"],
    ["a rest parameter", "...a: number[]", "{ a: 1 }"],
    ["no case", "a: number", ""],
    ["a spread", "a: number", "{ ...{ a: 1 } }"],
    ["a comment", "a: number", "{ /* one */ a: 1 }"],
  ])("with %s has no fix", (_, parameters, testCase) => {
    unfixed(`${CASES}@testCases([${testCase}])\nfunction t(${parameters}) {}\n`, message("t"));
  });
});

describe("a call that wouldn't compile is one to look at", () => {
  it.each([
    ["nothing imported", ""],
    ["a type import", `import type { mock, testCases, layer } from "MODULE";\n`],
    ["a type in an import", `import { type mock, type testCases, type layer } from "MODULE";\n`],
  ])("%s", (_, imports) => {
    const testing = `import "@typesugar/testing";\n${imports.replace("MODULE", "@typesugar/testing").replace(/, (type )?layer/, "")}`;
    offered(`${testing}@mock\ninterface Users { get(): string }\n`);
    offered(`${testing}@testCases([{ a: 1 }])\nfunction t(a: number): void { void a; }\n`);
    const effect = `import "@typesugar/effect";\n${imports.replace("MODULE", "@typesugar/effect").replace(/(type )?mock, (type )?testCases, /, "")}`;
    offered(
      `${effect}/** @service */\ninterface Database { url: string }\n@layer(Database)\nexport const live = { url: "x" };\n`
    );
  });

  it("a test with overloads", () => {
    const test = `function t(a: string): void;\n@testCases([{ a: 1 }])\nfunction t(a: unknown): void { void a; }\n`;
    offered(`import { testCases } from "@typesugar/testing";\n${test}`);
  });
});

describe("@layer", () => {
  const LAYER = `import { Effect, Context } from "effect";
import { layer, service } from "@typesugar/effect";
/** @service */
interface Database { readonly url: string }
class Clock extends Context.Tag("Clock")<Clock, { now(): number }>() {}
`;
  const report = (call: string) => `\`@layer\` is a retired form: write \`${call}(…)\``;

  it("is a call around the implementation", () => {
    check(
      `${LAYER}@layer(Database)\nexport const live = { url: "x" }; // local\n@layer(Clock, { requires: [Database] })\nconst clock = { now: () => 1 };\nvoid clock;\n`,
      [report("layer<Database>"), report("layer<typeof Clock, [Database]>")],
      `${LAYER}export const live = layer<Database>({ url: "x" }); // local\nconst clock = layer<typeof Clock, [Database]>({ now: () => 1 });\nvoid clock;\n`
    );
  });

  it("of an exported service is a call too", () => {
    const at = (before: string, live: string) =>
      `import { layer, service } from "@typesugar/effect";
/** @service */
export interface Mail { send(to: string): void }
${before}export const live = ${live};
`;
    const impl = "{ send: (to: string) => void to }";
    check(at("@layer(Mail)\n", impl), [report("layer<Mail>")], at("", `layer<Mail>(${impl})`));
  });

  it("around an Effect is one to look at: its errors and what it requires are in the type", () => {
    const effect = `Effect.gen(function* () { return { url: "x" }; })`;
    const { help, text } = offered(`${LAYER}@layer(Database)\nexport const live = ${effect};\n`);
    expect(help).toMatch(/^Put the implementation in the call\. .* `typeof Tag`\.$/);
    expect(text).toBe(`${LAYER}export const live = layer<Database>(${effect});\n`);
  });

  it("names a service of a namespace", () => {
    const services = `namespace Services {
  export class Mail extends Context.Tag("Mail")<Mail, { send(): void }>() {}
}\n`;
    check(
      `${LAYER}${services}@layer(Services.Mail)\nexport const live = { send() {} };\n`,
      [report("layer<typeof Services.Mail>")],
      `${LAYER}${services}export const live = layer<typeof Services.Mail>({ send() {} });\n`
    );
  });

  it("on a const with a type is one to look at", () => {
    const { text } = offered(
      `${LAYER}@layer(Database)\nexport const live: Database = { url: "x" };\n`
    );
    expect(text).toBe(`${LAYER}export const live: Database = layer<Database>({ url: "x" });\n`);
  });

  it.each([
    ["a property that the service doesn't have", `Database`, `{ url: "x", close() {} }`],
    ["an object without what the service needs", `Database`, `{}`],
    ["a layer", `Clock`, `Layer.succeed(Clock, { now: () => 1 })`],
    ["a value of another type", `Database`, `Object.freeze({ port: 1 })`],
  ])("of %s is one to look at", (_, service, impl) => {
    offered(
      `import { Layer } from "effect";\n${LAYER}@layer(${service})\nexport const live = ${impl};\n`
    );
  });

  it("of a value of the service's type is safe", () => {
    const at = (before: string, live: string) =>
      `${LAYER}declare const db: Database;\n${before}export const live = ${live};\n`;
    check(
      at("@layer(Database)\n", "(db)"),
      [report("layer<Database>")],
      at("", "layer<Database>((db))")
    );
  });

  it("may leave out what the service makes optional", () => {
    const cache = `/** @service */\ninterface Cache { get(): string; size?: number }\n`;
    const live = `{ get: () => "x" }`;
    check(
      `${LAYER}${cache}@layer(Cache)\nexport const live = ${live};\n`,
      [report("layer<Cache>")],
      `${LAYER}${cache}export const live = layer<Cache>(${live});\n`
    );
  });

  it("for a service that is no name has no fix", () => {
    const live = `\nexport const live = { url: "x" };\n`;
    const general = report("layer<Service, [Requires]>");
    unfixed(`${LAYER}@layer("Database")${live}`, general);
    unfixed(`${LAYER}@layer(Database, { requires: ["Clock"] })${live}`, general);
    unfixed(`${LAYER}@layer(Database, { requires: [...[Clock]] })${live}`, general);
    unfixed(`${LAYER}@layer(Database /* main */)${live}`, report("layer<Database>"));
  });
});

describe("@laws and @verifyLaws", () => {
  const INSTANCE = `const sum: Monoid<number> = { combine: (a, b) => a + b, empty: 0 };\nvoid sum;\n`;
  const MONOID = `import type { Monoid } from "@typesugar/std";\n`;

  it("are a call in a test file, which nothing writes for you", () => {
    const instead = (laws: string) =>
      `is a retired form: write \`laws(sum, ${laws}, { arbitrary })\` in a test file`;
    const laws = `import { laws } from "@typesugar/contracts";\ndeclare const mine: any;\n${MONOID}`;
    expect(unfixed(`${laws}@laws(mine)\n${INSTANCE}`, `\`@laws\` ${instead("mine")}`)).toMatch(
      /^The call is one test per law\. The decorator tests nothing unless/
    );
    const verify = `import { verifyLaws } from "typesugar";\n${MONOID}`;
    expect(
      unfixed(`${verify}@verifyLaws\n${INSTANCE}`, `\`@verifyLaws\` ${instead("monoidLaws")}`)
    ).toMatch(/^`@verifyLaws` has never verified anything/);
  });
});
