// remove-in 0.7.0: this file, with TS9054
/**
 * TS9054 for a call of a method on an optional chain that ran something else in typesugar 0.5
 * (PEP-073, "Moving to the tag"). What 0.5 ran was read off the published 0.5.0.
 * `method-instances.test.ts` has the calls on a plain value.
 */
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { transformCode } from "@typesugar/transformer-core";
import {
  createProgram,
  mainOf,
  ROOT,
  run,
  transformAll,
  type Files,
} from "./external-types-harness.js";

const ROWS = `/** @typeclass */ export interface Label<A> { label(a: A): string }
/** @syntax-methods Label */ export const __typesugar_syntax_methods_Label = true;
export interface Row { last: Row | null; next(): Row; prev(): Row | null }
export type Maybe = Row | null;
export const label = (row: Row): string => (void row, "the function");
`;
const instance = (name: string, type: string): string =>
  `/** @impl */ export const ${name}: Label<${type}> = { label: () => "${name}" };\n`;

/** What `is` of main.ts is, and what is said of it. */
function both(files: Files): { is: unknown; says: string[] } {
  const { code, diagnostics } = transformAll(files);
  return { is: run(code, "main.ts").is, says: diagnostics["main.ts"] };
}

/** What `use` runs for a `row` of a type, and what is said of it. */
function ranBy(use: string, row: string, instances: Record<string, string>) {
  const names = Object.keys(instances).join(", ");
  return both({
    "rows.ts":
      ROWS +
      Object.entries(instances)
        .map(([name, type]) => instance(name, type))
        .join(""),
    "main.ts": `import { label, ${names}, type Maybe, type Row } from "./rows.js";
void [label, ${names}];
const it: Row = { last: null, next: () => it, prev: () => it };
it.last = it;
const use = (row: ${row}) => ${use};
export const is = use(it);
export type _ = Maybe;`,
  });
}

describe("a function is called where 0.5 used an instance for a value that may be missing", () => {
  it.each([
    // The chain can end before the call that gives the value.
    ["row?.next()?.label()", "Row | undefined", "Row | undefined"],
    ["row?.prev()?.label()", "Maybe", "Row | null | undefined"],
    ["row?.next().next()?.label()", "Row | undefined", "Row | undefined"],
    ["row?.next().last?.label()", "Row | undefined", "Row | null | undefined"],
    // This `!` is in the source. Only one that typesugar adds is where a `?.` was.
    ["row!.last?.label()", "Row", "Row | null"],
    ["row!.prev()?.label()", "Row", "Row | null"],
  ])("%s, for %s", (use, row, type) => {
    const { is, says } = ranBy(use, row, { maybe: type });
    expect(is).toBe("the function");
    expect(says).toEqual([
      expect.stringContaining(
        "This label() now calls the function label. typesugar 0.5 used maybe\n"
      ),
    ]);
  });

  it("nothing where 0.5 had an error, as the value may be null too", () => {
    const use = "row?.next().last?.label()";
    const { is, says } = ranBy(use, "Row | undefined", { maybe: "Row | undefined" });
    expect({ is, says }).toEqual({ is: "the function", says: [] });
  });

  it("the instance whose type is written as the value's, of two for one type", () => {
    const { says } = ranBy("row?.label()", "Maybe", { spelled: "Row | null", named: "Maybe" });
    expect(says).toEqual([expect.stringContaining("typesugar 0.5 used named\n")]);
  });
});

it.each(["Record<string, any>", "Map<string, any>"])(
  "a function is called where 0.5 called the constant's own method, for %s",
  (type) => {
    const { is, says } = both({
      "who.ts": `export const who = (x: ${type}): string => (void x, "the function");`,
      "main.ts": `import { who } from "./who.js";
void who;
const x: ${type} = { who: () => "own" } as any;
export const is = x?.who();`,
    });
    expect(is).toBe("the function");
    expect(says).toEqual([
      expect.stringContaining(
        "This who() now calls the function who. typesugar 0.5 called the value's own"
      ),
    ]);
  }
);

// In 0.7.0 this goes to method-instances.test.ts, without the messages.
it("an instance runs where 0.5 called what a `declare global` declares, a polyfill or nothing", () => {
  const files = (type: string, use: string): Files => ({
    "polyfill.ts": `declare global { interface Number { who(): string } }
Number.prototype.who = () => "polyfill";
export {};`,
    "main.ts": `import "./polyfill.js";
/** @typeclass */ interface Name<A> { who(a: A): string }
/** @impl */ const name: Name<${type}> = { who: () => "name" };
void name;
const use = (at?: number) => ${use};
export const is = use(4);`,
  });
  try {
    const { is, says } = both(files("number", "[at!.who(), at?.who()].join()"));
    expect(is).toBe("name,name");
    const before = "typesugar 0.5 called the one that a `declare global` declares";
    expect(says).toEqual([
      expect.stringMatching(
        `This who\\(\\) now uses name. ${before}\n.*To call that one, write at!\\["who"\\]`
      ),
      expect.stringMatching(
        `This who\\(\\) now uses name. ${before}\n.*To call that one, write at\\?.\\["who"\\]`
      ),
    ]);
    // None fits, or only as a part of a union: it is the polyfill's, and no error.
    for (const type of ["string", "number | string"]) {
      expect(both(files(type, "at!.who()"))).toEqual({ is: "polyfill", says: [] });
    }
  } finally {
    delete (Number.prototype as { who?: unknown }).who;
  }
});

it("where the transformer runs by itself, as under ts-patch", () => {
  const files: Files = {
    "marks.ts": `/** @typeclass */ export interface Mark<A> { mark(a: A): string }
/** @impl Mark<string | null> */ export const wide: Mark<string | null> = { mark: () => "wide" };
export function mark<A>(self: Iterable<A>): string { return "function"; }`,
    "main.ts": `import { mark, wide } from "./marks.js";
void [mark, wide];
const x = "a" as string;
export const is = x.mark();`,
  };
  const fileName = path.join(ROOT, "main.ts");
  const { code, diagnostics } = transformCode(files["main.ts"], {
    fileName,
    program: createProgram(files),
  });
  expect(code).toContain("mark(x)");
  const message = expect.stringContaining(
    "This mark() now calls the function mark. typesugar 0.5 used wide"
  );
  expect(diagnostics?.map((d) => d.message)).toEqual([message]);
  expect(mainOf(files).said).toEqual(message);
});

describe("an extension whose name is that of a parameter at the call", () => {
  const main = (use: string, { member = "", instance = "" }): Files => ({
    "ext.ts": `export const show = (x: object): string => (void x, "the function");`,
    "main.ts": `import { extend } from "typesugar";
import { show } from "./ext.js";
/** @typeclass */ interface Show<A> { show(a: A): string }
class C { v = 1; ${member} go(show: string) { return ${use}; } }
${instance}
const c = new C();
export const is = c.go("");`,
  });
  const instance = `/** @impl */ const showC: Show<C> = { show: () => "showC" };`;
  const member = `show: any = () => "own";`;

  // There is no call to write with the name: it would call the parameter.
  it.each([
    ["extend(this).show()", { instance }, "showC", "uses showC"],
    ["extend(this).show()", { instance, member }, "showC", "uses showC"],
    ["extend(this).show()", { member }, "own", "calls the value's own"],
    ["extend(c).show()", { member }, "own", "calls the value's own"],
  ])("0.5 used it for %s, with %o", (use, has, runs, now) => {
    const { is, says } = both(main(use, has));
    expect(is).toBe(runs);
    expect(says).toEqual([
      expect.stringContaining(`This show() now ${now}. typesugar 0.5 called the function show`),
    ]);
    expect(says[0]).not.toContain("help");
  });

  it.each([
    ["extend(this).show()", {}, "the function"],
    ["extend(c).show()", {}, "the function"],
    ["extend(c).show()", { instance }, "showC"],
  ])("nothing where the same runs: %s, with %o", (use, has, runs) => {
    expect(both(main(use, has))).toEqual({ is: runs, says: [] });
  });

  // `extend` calls the function all the same, by another name.
  const imported = {
    "ext.ts": `export const show = (x: object): string => (void x, "the function");`,
  };
  const own = `/** @extension */ export function show(x: object): string { return void x, "the function"; }`;
  const onEntry = (files: Files, head: string, value: string, use: string): Files => ({
    ...files,
    "main.ts": `import { extend } from "typesugar";
${head}
const row: { [name: string]: any; id: number } = ${value};
export const is = ((show: string) => ${use})("");`,
  });
  describe.each([
    ["an import", imported, `import { show } from "./ext.js"; void show;`],
    ["of the file", {}, own],
  ])("%s, for a value that may have the method", (_, files, head) => {
    const value = `{ id: 1, show: () => "own" }`;

    it("runs as in 0.5, and nothing is said", () => {
      expect(both(onEntry(files, head, value, "extend(row).show()"))).toEqual({
        is: "the function",
        says: [],
      });
    });

    it("comes before an entry whose body 0.5 put in, and that is said", () => {
      const main = onEntry(files, head, value, "extend(row).show()");
      const record = main["main.ts"].replace(
        "{ [name: string]: any; id: number }",
        "Record<string, any>"
      );
      const { is, says } = both({ ...main, "main.ts": record });
      expect(is).toBe("the function");
      expect(says).toEqual([
        expect.stringContaining(
          "This show() now calls the function show. typesugar 0.5 called the value's own"
        ),
      ]);
    });
  });
});

describe("0.5 put the body of an entry of a constant in place of the call", () => {
  const main = (tag: string, use: string): Files => ({
    "main.ts": `/** @typeclass */ interface Tag<A> { tag(a: A, n?: number): string }
type Fn = (n?: number) => string;
/** @impl */ const tagLib: Tag<Record<string, Fn>> = { tag: () => "instance" };
const word = "entry";
const lib: Record<string, Fn> = { tag: ${tag} };
let n = 0;
export const is = ${use};`,
  });

  it.each([
    [`() => "entry"`, "lib.tag()"],
    [`() => word`, "lib.tag()"],
    // With an argument that it doesn't take, too.
    [`() => "entry"`, "lib.tag(n++)"],
    [`() => "entry"`, "lib?.tag()"],
  ])("{ tag: %s }, and %s", (tag, use) => {
    const { is, says } = both(main(tag, use));
    expect(is).toBe("instance");
    expect(says).toEqual([
      expect.stringMatching(
        /This tag\(\) now uses tagLib. typesugar 0.5 called the value's own\n.*write lib(\?\.)?\["tag"\]\(/
      ),
    ]);
  });

  it.each([
    // Nor could 0.5: it called the instance.
    [`() => { let s = ""; for (const c of word) s += c; return s; }`, "lib.tag()"],
    [`() => word`, "((word: string) => lib.tag())(word)"],
    [`() => "entry"`, "((lib: Record<string, Fn>) => lib.tag())(lib)"],
  ])("nothing for { tag: %s }, and %s", (tag, use) => {
    expect(both(main(tag, use))).toEqual({ is: "instance", says: [] });
  });
});
