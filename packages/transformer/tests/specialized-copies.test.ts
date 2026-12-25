/**
 * What a specialized copy of a function may be made of, where it goes, and
 * which types it has (PEP-074, Wave 1). Each case is transformed, checked by
 * TypeScript in its expanded form, and run.
 */
import { afterAll, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as ts from "typescript";
import { transformCode } from "@typesugar/transformer-core";
import {
  run,
  transformAll,
  transformErrors,
  typecheck,
  type Files,
} from "./external-types-harness.js";

const EQ = `/** @typeclass */
interface Eq<A> { equals(a: A, b: A): boolean }
/** @impl Eq<number> */
const eqId: Eq<number> = { equals: (a, b) => a === b };
/** @impl Eq<string> */
const eqName: Eq<string> = { equals: (a, b) => a.toLowerCase() === b.toLowerCase() };
`;

/** The calls in `code` that still pass an instance named `eq…`. */
const passes = (code: string) => /\(.*\beq[A-Z]\w*\)/.test(code.replace(/^.*\bequals:.*$/gm, ""));
const copies = (code: string) => code.match(/^(?:async )?function __typesugar___\w+/gm) ?? [];

/** Transform `source`, require that its expansion type-checks, and run it. */
function expand(source: string, others: Files = {}) {
  const files = { "main.ts": EQ + source, ...others };
  const t = transformAll(files);
  expect(transformErrors(t)).toEqual({});
  expect(typecheck(t.code)).toEqual([]);
  return {
    code: t.code["main.ts"],
    hints: t.diagnostics["main.ts"].filter((d) => /specializ/i.test(d)).join("\n"),
    exports: run(t.code, "main.ts"),
  };
}

const CONTAINS = `function contains<A>(xs: A[], x: A, E: Eq<A>): boolean {
  return xs.some((y) => E.equals(y, x));
}
`;

describe("a function that can change isn't copied", () => {
  it.each([
    ["a let", `let has = <A>(xs: A[], x: A, E: Eq<A>): boolean => xs.some((y) => E.equals(y, x));`],
    ["a function that is assigned to", `${CONTAINS.replace("contains", "has")}`],
  ])("%s", (_, declaration) => {
    const r = expand(`${declaration}
export const before = has([1], 1, eqId);
// @ts-ignore a function can be assigned to in JavaScript
has = () => false;
export const after = has([1], 1, eqId);`);
    expect([r.exports.before, r.exports.after]).toEqual([true, false]);
    expect(copies(r.code)).toEqual([]);
  });
});

describe("where a copy goes", () => {
  it("is one function at the top of the module, for every call with the same types", () => {
    const r = expand(`${CONTAINS}
export function one(ids: number[]) { return contains(ids, 1, eqId); }
export function two(ids: number[]) { return () => { if (ids.length) { return contains(ids, 2, eqId); } return false; }; }
export const three = contains([3], 3, eqId);`);
    expect(copies(r.code)).toHaveLength(1);
    expect(passes(r.code)).toBe(false);
    expect([r.exports.one([1]), r.exports.two([1])(), r.exports.three]).toEqual([
      true,
      false,
      true,
    ]);
  });

  it("is another one for another instance, or for another type", () => {
    const r = expand(`/** @impl Eq<number | string> */
const eqAny: Eq<number | string> = { equals: (a, b) => a === b };
${CONTAINS}
export const all = [
  contains([1], 1, eqId),
  contains(["A"], "a", eqName),
  contains<number>([1], 1, eqAny),
  contains<number | string>([1, "a"], "a", eqAny),
];`);
    expect(copies(r.code)).toHaveLength(4);
    expect(r.exports.all).toEqual([true, true, true, true]);
  });

  it("exists before a call above the function", () => {
    const r = expand(`export const early = contains([1], 1, eqId);\n${CONTAINS}`);
    expect(copies(r.code)).toHaveLength(1);
    expect(r.exports.early).toBe(true);
  });

  it("exists when another module of an import cycle calls first", () => {
    const files: Files = {
      "main.ts": `${EQ}import { seen } from "./other.js";
${CONTAINS}
export function hasOne(ids: number[]): boolean { return contains(ids, 1, eqId); }
export const result = seen;`,
      "other.ts": `import { hasOne } from "./main.js";
export const seen: boolean = hasOne([1]);`,
    };
    const t = transformAll(files);
    expect(typecheck(t.code)).toEqual([]);
    expect(copies(t.code["main.ts"])).toHaveLength(1);
    expect(run(t.code, "main.ts").result).toBe(true);
  });
});

describe("a copy uses only what the top of the module has", () => {
  it("copies a function declared in a function, when all it uses is there", () => {
    const r = expand(
      `export function outer(ids: number[]) {\n${CONTAINS}  return contains(ids, 1, eqId);\n}`
    );
    expect(copies(r.code)).toHaveLength(1);
    expect(r.exports.outer([1])).toBe(true);
  });

  it.each([
    [
      "a local of the function around it",
      "'offset'",
      `export function f(offset: number) {
  const near = <A>(xs: A[], x: A, E: Eq<A>): boolean => offset > 0 && xs.some((y) => E.equals(y, x));
  return near([1], 1, eqId);
}`,
    ],
    [
      "a name that is something else at the top",
      "'limit'",
      `const limit = -1;
export function f(limit: number) {
  const near = <A>(xs: A[], x: A, E: Eq<A>): boolean => xs.length <= limit && xs.some((y) => E.equals(y, x));
  return near([1], 1, eqId) && limit !== undefined;
}`,
    ],
    [
      "a private member of its namespace",
      "'max'",
      `namespace N {
  const max = 5;
  function near<A>(xs: A[], x: A, E: Eq<A>): boolean { return xs.length <= max && xs.some((y) => E.equals(y, x)); }
  export const go = (n: number) => near([n], n, eqId);
}
export const f = N.go;`,
    ],
    [
      "a type declared in the function around it",
      "'Ids'",
      `export function f(n: number) {
  type Ids = number[];
  const near = (xs: Ids, x: number, E: Eq<number>): boolean => xs.some((y) => E.equals(y, x));
  return near([n], n, eqId);
}`,
    ],
    [
      "a type argument declared there",
      "'Local'",
      `export function f(n: number) {
  interface Local { id: number }
  /** @impl Eq<Local> */
  const eqLocal: Eq<Local> = { equals: (a, b) => a.id === b.id };
  const local: Local = { id: n };
  return contains([local], local, eqLocal);
}
${CONTAINS}`,
    ],
  ])("passes the instance for %s", (_, name, source) => {
    const r = expand(source);
    expect(copies(r.code)).toEqual([]);
    expect(r.hints).toContain(name);
    expect(r.exports.f(3)).toBe(true);
  });

  it("passes the instance to a function with a \`this\` parameter", () => {
    const r =
      expand(`function has<A>(this: void, x: A, y: A, E: Eq<A>): boolean { return E.equals(x, y); }
export const r = has(1, 1, eqId);`);
    expect(copies(r.code)).toEqual([]);
    expect(r.exports.r).toBe(true);
  });
});

describe("the types of a copy", () => {
  it("replace the type parameters, in the body too", () => {
    const r = expand(`function keep<A>(xs: readonly A[], x: A, E: Eq<A>): A[] {
  const kept: A[] = xs.filter((y) => E.equals(y, x));
  const again = (more: A): A[] => [...kept, more];
  return again(x) as A[];
}
const ids: number[] = [1, 2];
export const kept: number[] = keep(ids, 1, eqId);`);
    expect(r.code).toContain("const kept: number[]");
    expect(r.code).toContain("(more: number): number[]");
    expect(r.code).toContain("xs: readonly number[]");
    expect(r.exports.kept).toEqual([1, 1]);
  });

  it("come from the declared type of a const, where the function leaves them out", () => {
    const r =
      expand(`type Finder = (xs: number[], x: number, E: Eq<number>, from?: number) => number | undefined;
const find: Finder = (xs, x, E, from) => xs.slice(from).find((y) => E.equals(y, x));
export const found = [find([1, 2], 2, eqId), find([1, 2], 1, eqId, 1)];`);
    expect(copies(r.code)).toHaveLength(1);
    expect(r.code).toMatch(/from\?: number/);
    expect(r.exports.found).toEqual([2, undefined]);
  });

  it("keep an optional parameter, a default and a rest", () => {
    const r =
      expand(`function count<A>(E: Eq<A>, x: A, from?: number, step = 1, ...xs: A[]): number {
  return xs.slice(from).filter((y) => E.equals(y, x)).length * step;
}
export const counts = [count(eqId, 1), count(eqId, 1, 0, 2, 1, 1), count(eqId, 1, undefined, undefined, 1)];`);
    expect(r.exports.counts).toEqual([0, 4, 1]);
    expect(passes(r.code)).toBe(false);
  });

  it("leave a type parameter of an inner function alone", () => {
    const r = expand(`function has<A>(xs: A[], x: A, E: Eq<A>): boolean {
  const same = <A>(a: A): A => a;
  return same(xs).some((y) => E.equals(y, x));
}
export const r = has([1], 1, eqId);`);
    expect(r.code).toMatch(/same = <A,?>\(a: A\): A/);
    expect(r.exports.r).toBe(true);
  });

  it("aren't guessed for a function with overloads", () => {
    const r = expand(`function has(x: number, y: number, E: Eq<number>): boolean;
function has(x: string, y: string, E: Eq<string>): boolean;
function has(x: any, y: any, E: Eq<any>): boolean { return E.equals(x, y); }
export const all = [has(1, 1, eqId), has("A", "a", eqName)];`);
    expect(copies(r.code)).toEqual([]);
    expect(r.hints).toContain("overloads");
    expect(r.exports.all).toEqual([true, true]);
  });
});

// Packages are told apart by their package.json, so these are real files.
describe("a package's code stays in the package", () => {
  const made: string[] = [];
  afterAll(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

  const SOURCE = `/** @typeclass */
export interface Eq<A> { equals(a: A, b: A): boolean }
/** @impl Eq<number> */
export const eqId: Eq<number> = { equals: (a, b) => a === b };
`;
  const DECLARATION = SOURCE.replace("export const eqId", "export declare const eqId").replace(
    / = \{ equals.*;/,
    ";"
  );

  function inApp(
    kind: "own file" | "linked" | "installed" | "declaration" | "paths",
    main: string
  ) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-copies-")));
    made.push(root);
    const write = (file: string, text: string) => {
      const to = path.join(root, file);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, text);
      return to;
    };
    write("app/package.json", `{"name":"app","type":"module"}`);
    const sibling = kind === "linked" || kind === "paths" ? "points" : "app/node_modules/points";
    if (kind === "own file") {
      write("app/src/points.ts", SOURCE);
    } else {
      const file = kind === "declaration" ? "index.d.ts" : "index.ts";
      write(`${sibling}/package.json`, `{"name":"points","version":"1.0.0","types":"${file}"}`);
      write(`${sibling}/${file}`, kind === "declaration" ? DECLARATION : SOURCE);
    }
    if (kind === "linked") {
      fs.mkdirSync(path.join(root, "app/node_modules"));
      fs.symlinkSync(
        path.join(root, "points"),
        path.join(root, "app/node_modules/points"),
        "junction"
      );
    }
    const from = kind === "own file" ? "./points.js" : "points";
    const text = `import { eqId, type Eq } from "${from}";\n${main}`;
    const fileName = write("app/src/main.ts", text);
    const program = ts.createProgram([fileName], {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      types: [],
      ...(kind === "paths" ? { paths: { points: [path.join(root, "points/index.ts")] } } : {}),
    });
    const r = transformCode(text, { fileName, program });
    return { code: r.code, hints: (r.diagnostics ?? []).map((d) => d.message).join("\n") };
  }

  const CALL = `${CONTAINS}export const r = contains([1], 1, eqId);`;

  it("copies for an instance from another file of the project", () => {
    expect(copies(inApp("own file", CALL).code)).toHaveLength(1);
    expect(inApp("own file", `export const r = eqId.equals(1, 2);`).code).toContain("1 === 2");
  });

  it.each(["linked", "installed", "paths"] as const)(
    "passes the instance of a %s package",
    (kind) => {
      const r = inApp(kind, CALL);
      expect(copies(r.code)).toEqual([]);
      expect(r.code).toContain("contains([1], 1, eqId)");
      expect(r.hints).toContain("'eqId' is another package's, whose code stays in that package");
      expect(inApp(kind, `export const r = eqId.equals(1, 2);`).code).toContain(
        "eqId.equals(1, 2)"
      );
    }
  );

  it("passes an instance that is only a declaration", () => {
    const r = inApp("declaration", CALL);
    expect(r.code).toContain("contains([1], 1, eqId)");
    expect(r.hints).toContain("only visible as a declaration");
  });

  it("asks each method of an instance that is made from a package's", () => {
    const r = inApp(
      "linked",
      `/** @impl Eq<number> */
const mine: Eq<number> = { equals: eqId.equals };
${CONTAINS}export const r = contains([1], 1, mine);
export const same = mine.equals(1, 2);`
    );
    expect(r.code).not.toContain("===");
  });
});
