/**
 * An exported `@typeclass` whose file has a namespace of its name too. The companion that the macro
 * writes was an `export const Get`, which can't merge with a namespace: no such file could be loaded.
 */
import { describe, expect, it } from "vitest";
import {
  emitDeclarations,
  mainOf,
  run,
  transformAll,
  typecheck,
  type Files,
} from "./external-types-harness.js";

const INTERFACE = `/** @typeclass */ export interface Get<A> { get(a: A): string }\n`;
const NAMESPACE = `export namespace Get {
  export const string: Get<string> = { get: (a) => a + "!" };
  export const twice = (a: string): string => string.get(a) + string.get(a);
}\n`;
const NUMBER = `/** @impl */ export const getNumber: Get<number> = { get: (a) => "n" + a };\n`;

/** The exports of `entry`, once all files type-check, and the declarations of them do. */
function loaded(files: Files, entry = "main.ts"): Record<string, any> {
  const { code, diagnostics } = transformAll(files);
  expect(Object.values(diagnostics).flat()).toEqual([]);
  expect(typecheck(code)).toEqual([]);
  const declared = emitDeclarations(code);
  expect(typecheck(declared)).toEqual([]);
  return { ...run(code, entry), declared };
}

describe.each([
  ["before the interface", NAMESPACE + INTERFACE],
  ["after the interface", INTERFACE + NAMESPACE],
])("a namespace %s", (_, both) => {
  it("stays the companion", () => {
    const { Get } = loaded({ "main.ts": both });
    expect(Object.keys(Get)).toEqual(["string", "twice"]);
    expect(Get.twice("a")).toBe("a!a!");
  });

  it.each([
    ["before", (both: string) => NUMBER + both],
    ["after", (both: string) => both + NUMBER],
  ])("gets the file's own instance for a primitive, written %s it", (_, place) => {
    const { Get, declared } = loaded({ "main.ts": place(both) });
    expect(Object.keys(Get).sort()).toEqual(["number", "string", "twice"]);
    expect([Get.number.get(1), Get.string.get("a")]).toEqual(["n1", "a!"]);
    expect(declared["main.d.ts"]).toContain("const number: typeof getNumber");
  });

  it("is there for another file", () => {
    const { is } = loaded({
      "get.ts": both + NUMBER,
      "main.ts": `import { Get } from "./get.js";
const number: Get<number> = Get.number;
export const is = [number.get(1), Get.string.get("a"), Get.twice("b")];`,
    });
    expect(is).toEqual(["n1", "a!", "b!b!"]);
  });
});

it("is not touched where the typeclass isn't exported", () => {
  const own = (INTERFACE + NAMESPACE).replaceAll("export interface", "interface");
  const { is } = loaded({
    "main.ts": `${own.replace("export namespace", "namespace")}export const is = Get.twice("a");`,
  });
  expect(is).toBe("a!a!");
});

it("two namespaces, of which one has only types", () => {
  const types = `export namespace Get { export type Of<A> = Get<A>[]; }\n`;
  const { Get } = loaded({ "main.ts": types + INTERFACE + NAMESPACE + NUMBER });
  expect([Get.number.get(1), Get.string.get("a")]).toEqual(["n1", "a!"]);
});

it("one with only types has the companion beside it, as before", () => {
  const types = `export namespace Get { export type Of<A> = Get<A>[]; }\n`;
  const files = { "main.ts": types + INTERFACE + NUMBER };
  expect(mainOf(files).code).toContain("export const Get = {");
  expect(loaded(files).Get.number.get(1)).toBe("n1");
});

it.each([
  ["number", `export const number = 1;`],
  ["getNumber", `export const getNumber = 1;`],
])("a name that is there already is an error: %s", (name, member) => {
  const { said } = mainOf({
    "main.ts": `${INTERFACE}export namespace Get { ${member} }\n${NUMBER}`,
  });
  expect(said).toContain(
    `@typeclass Get: '${name}' is a name in namespace Get, and typesugar adds 'Get.number' to it ` +
      `for the instance 'getNumber'. Rename one of the two.`
  );
});
