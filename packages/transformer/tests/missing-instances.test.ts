/**
 * What an error says where an instance is missing: which one would do and how to get it (TS9001),
 * and that no call can fill in a parameter (TS9018). For TS9016 and TS9017, see
 * implicit-type-arguments.test.ts, and cli-fix.test.ts for the fixes.
 */
import * as path from "node:path";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";
import { TransformationPipeline } from "../src/pipeline.js";
import { emitDeclarations, type Files, ROOT, transformAll } from "./external-types-harness.js";

const GRAPH = `import { implicit, type Implicit } from "typesugar";
/** @typeclass */ export interface GraphLike<G, N, E> { nodes(g: G): readonly N[]; ends(e: E): readonly [N, N] }
export function size<G, N, E>(graph: G, GL: Implicit<GraphLike<G, N, E>> = implicit()): number { return GL.nodes(graph).length; }
/** @typeclass */ export interface Named<A> { nameOf(a: A): string }
export function named<A>(a: A, N: Implicit<Named<A>> = implicit()): string { return N.nameOf(a); }
`;
const LINKS = `export interface Link { readonly from: number; readonly to: number }
export class Links { constructor(readonly all: readonly Link[]) {} }
`;
const LINKS_GRAPH = `import type { GraphLike } from "./graph.js";
import type { Link, Links } from "./links.js";
/** @impl */ export const linksGraph: GraphLike<Links, number, Link> = { nodes: (g) => g.all.map((l) => l.from), ends: (l) => [l.from, l.to] };
`;

const NAMED = `import { named, type Named } from "./graph.js";
import { Links } from "./links.js";
`;

/** The errors and warnings of `main.ts`, each with the text that it is at. */
function said(main: string, others: Files = {}): { text: string; message: string }[] {
  const files = { "graph.ts": GRAPH, "links.ts": LINKS, ...others, "main.ts": main };
  return transformAll(files, ["main.ts"]).located["main.ts"];
}
/** The one error of `main.ts`, by lines. */
function linesOf(main: string, others: Files = {}): string[] {
  const all = said(main, others);
  expect(all).toHaveLength(1);
  return all[0].message.split("\n").map((line) => line.trim());
}

/** The one TS9001 of `main.ts`, in a project with packages. */
function missingOnDisk(files: Files): string {
  const disk = new Map(Object.entries(files).map(([name, text]) => [path.join(ROOT, name), text]));
  const main = path.join(ROOT, "main.ts");
  const { diagnostics } = new TransformationPipeline(
    {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      skipLibCheck: true,
      types: [],
    },
    [main],
    {
      readFile: (name: string) => disk.get(name) ?? ts.sys.readFile(name),
      fileExists: (name: string) => disk.has(name) || ts.sys.fileExists(name),
    }
  ).transform(main);
  const missing = diagnostics.filter((d) => d.message.includes("TS9001"));
  expect(missing).toHaveLength(1);
  return missing[0].message;
}

describe("TS9001 says where an instance is", () => {
  const SIZE = `import { size } from "./graph.js";
import { Links } from "./links.js";
size(new Links([]));`;
  const DECLARE =
    "= help: Declare one: /** @impl */ const graphLikeLinks: GraphLike<Links, …, …> = …";

  it("nowhere: how to declare it", () => {
    expect(linesOf(SIZE)).toEqual([
      "[TS9001] No instance found for `GraphLike<Links, unknown, unknown>`",
      "= note: implicit parameter: GL",
      DECLARE,
    ]);
  });

  it("not for a type that nothing says: that has to be written", () => {
    const main = `import { implicit } from "typesugar";
import type { Named } from "./graph.js";
class Names<A> { constructor(readonly N: Named<A> = implicit()) {} }
export const names = new Names();`;
    expect(linesOf(main)).toEqual([
      "[TS9001] No instance found for `Named<unknown>`",
      "= note: implicit parameter: N",
      "= note: Nothing here says what `A` is",
      "= help: Write it: new Names<…>()",
    ]);
  });

  it("in a file of the project that this one doesn't import", () => {
    const others = { "links-graph.ts": LINKS_GRAPH };
    const help = 'import { linksGraph } from "./links-graph.js"';
    expect(linesOf(SIZE, others).at(-1)).toContain(help);
    const summoned = `import { summon } from "typesugar";
import type { GraphLike } from "./graph.js";
import type { Link, Links } from "./links.js";
summon<GraphLike<Links, number, Link>>();`;
    expect(linesOf(summoned, others).at(-1)).toContain(help);
  });

  it("but not one for another type there", () => {
    const others = { "links-graph.ts": LINKS_GRAPH.replace("<Links,", "<Link[],") };
    expect(linesOf(SIZE, others).at(-1)).toBe(DECLARE);
  });

  it("two of them: none is the one", () => {
    const others = {
      "links-graph.ts": LINKS_GRAPH,
      "other-graph.ts": LINKS_GRAPH.replace("linksGraph", "otherGraph"),
    };
    expect(linesOf(SIZE, others).join()).not.toContain("import {");
  });

  it.each([
    ["0.5.0", "graph 0.5.0, and the GraphLike asked for is that of 0.6.0"],
    ["0.6.0", "another copy of graph 0.6.0"],
  ])("for the typeclass of a second copy of its package, %s", (version, which) => {
    const packageOf = (name: string, version: string) =>
      JSON.stringify({ name, version, types: "index.d.ts", peerDependencies: { peer: "*" } });
    const published = emitDeclarations({ "graph.ts": GRAPH, "links.ts": LINKS });
    const all: Files = {
      "node_modules/graph/package.json": packageOf("graph", "0.6.0"),
      "node_modules/graph/index.d.ts": published["graph.d.ts"],
      "node_modules/links/package.json": packageOf("links", "1.0.0"),
      "node_modules/links/index.d.ts": `${published["links.d.ts"]}
/** @impl */ export declare const linksGraph: import("graph").GraphLike<Links, number, Link>;`,
      "node_modules/links/node_modules/graph/package.json": packageOf("graph", version),
      "node_modules/links/node_modules/graph/index.d.ts": published["graph.d.ts"],
      // TypeScript takes two copies of one version for the same, unless their peers differ.
      "node_modules/peer/package.json": packageOf("peer", "1.0.0"),
      "node_modules/links/node_modules/peer/package.json": packageOf("peer", "2.0.0"),
      "main.ts": `import { size } from "graph";
import { Links } from "links";
size(new Links([]));`,
    };
    const error = missingOnDisk(all);
    expect(error).toContain(`= note: linksGraph ("links") is for the GraphLike of ${which}\n`);
    expect(error).toContain(
      "= help: Install one copy of graph, so that both have the same GraphLike"
    );
  });

  it.each<[string, Files]>([
    ["", {}],
    [
      ", whose files have a package.json of their own",
      { "node_modules/graph/dist/package.json": '{ "type": "module" }' },
    ],
  ])("in an entry of the typeclass's package that no file imports%s", (_, more) => {
    const published = emitDeclarations({
      "graph.ts": GRAPH,
      "links.ts": LINKS,
      "links-graph.ts": LINKS_GRAPH,
    });
    const entry = (name: string) => ({
      types: `./dist/${name}.d.ts`,
      default: `./dist/${name}.js`,
    });
    const error = missingOnDisk({
      "node_modules/graph/package.json": JSON.stringify({
        name: "graph",
        version: "1.0.0",
        exports: { ".": entry("graph"), "./links": entry("links"), "./all": entry("links-graph") },
      }),
      "node_modules/graph/dist/graph.d.ts": published["graph.d.ts"],
      "node_modules/graph/dist/links.d.ts": published["links.d.ts"],
      "node_modules/graph/dist/links-graph.d.ts": published["links-graph.d.ts"],
      ...more,
      "main.ts": `import { size } from "graph";
import { Links } from "graph/links";
size(new Links([]));`,
    });
    expect(error).toContain('import { linksGraph } from "graph/all"');
  });

  it.each([
    ["ends a sentence", "The nodes of a Links. @impl", true],
    ["names its instance", "The nodes. @impl GraphLike<Links, number, Link>", true],
    ["names it in brackets", 'The nodes. @impl("GraphLike<Links, number, Link>")', true],
    [
      "names it with its module",
      'The nodes. @impl import("./graph.js").GraphLike<Links, number, Link>',
      true,
    ],
    ["has a description", "The nodes. @impl GraphLike<Links, number, Link> - by from", true],
    ["is before another tag", "The nodes. @impl @internal", true],
    ["is what the comment is about", "Passed by hand, so it has no @impl tag.", false],
    ["ends what the comment says", "Passed by hand, without an @impl.", false],
    ["names a type in a sentence", "Not an @impl GraphLike<Links> of ours.", false],
    ["names two types in a sentence", "Not like @impl Eq<Link> or Ord<Link>", false],
  ])("here, with an @impl that %s", (_, comment, isMisplaced) => {
    const main = `import { size, type GraphLike } from "./graph.js";
import { type Link, Links } from "./links.js";
/** ${comment} */
const linksGraph: GraphLike<Links, number, Link> = { nodes: () => [], ends: (l) => [l.from, l.to] };
size(new Links([]));`;
    const lines = linesOf(main).join("\n");
    if (isMisplaced) {
      expect(lines).toContain(
        "its @impl comes after other text on the line, which makes it no tag"
      );
      expect(lines).toContain("= help: Put the @impl on a line of its own");
    } else {
      expect(lines).toContain("has no @impl tag, so nothing uses it by itself");
      expect(lines).toContain("= help: Add /** @impl */ above it");
    }
  });

  it("only for a base class", () => {
    const main = `${NAMED}class More extends Links {}
/** @impl */ const namedLinks: Named<Links> = { nameOf: () => "" };
named(new More([]));`;
    expect(linesOf(main)[2]).toMatch(/^= note: `namedLinks` is for Links, which is another type/);
  });

  it("no derive for a typeclass that has none", () => {
    const main = `import { summon } from "typesugar";
import type { Named } from "./graph.js";
import type { Links } from "./links.js";
summon<Named<Links>>();`;
    expect(linesOf(main)).toEqual([
      "[TS9001] No instance found for `Named<Links>`",
      "= help: Declare one: /** @impl */ const namedLinks: Named<Links> = …",
    ]);
  });
});

describe("TS9001 for a type that the caller of the function chooses", () => {
  const NOTE = "= note: `G` can be any type here, so only the caller can have the instance";
  const give = (name: string, parameter: string): string =>
    `= help: Give ${name} a parameter that its callers fill in: \`${parameter} = implicit()\``;
  it.each<[string, string, string]>([
    [
      "with the type parameters that are missing",
      `import { size } from "./graph.js";
export function twice<G>(g: G): number { return 2 * size(g); }`,
      `${give("`twice`", "GL: GraphLike<G, N, E>")}, and the type parameters N and E`,
    ],
    [
      "under other names, where it has those",
      `import { size } from "./graph.js";
export function twice<G, N>(g: G, n: N): [number, N] { return [size(g), n]; }`,
      `${give("`twice`", "GL: GraphLike<G, N2, E>")}, and the type parameters N2 and E`,
    ],
    [
      "under another name than the function's own parameter",
      `${NAMED}void Links; export function twice<G>(g: G, N: number): string { return named(g) + N; }`,
      give("`twice`", "N2: Named<G>"),
    ],
    [
      "for a type with it inside",
      `${NAMED}void Links; export const twice = <G,>(g: G): string => named([g]);`,
      give("`twice`", "N: Named<G[]>"),
    ],
    [
      "for summon",
      `import { summon } from "typesugar";
import type { Named } from "./graph.js";
export class Twice<G> { of(g: G): string { return summon<Named<G>>().nameOf(g); } }`,
      give("`of`", "N: Named<G>"),
    ],
    [
      "for the constructor, in a field",
      `import { implicit } from "typesugar";
import type { Named } from "./graph.js";
class Names<A> { constructor(readonly N: Named<A> = implicit()) {} }
export class Twice<G> { names = new Names<G>(); }`,
      give("the constructor", "N: Named<G>"),
    ],
    [
      "for the constructor, in a getter",
      `${NAMED}void Links; export class Twice<G> { constructor(readonly g: G) {} get name(): string { return named(this.g); } }`,
      give("the constructor", "N: Named<G>"),
    ],
    [
      "for the constructor, in a default",
      `import { implicit } from "typesugar";
import type { Named } from "./graph.js";
class Names<A> { constructor(readonly N: Named<A> = implicit()) {} }
export class Twice<G> { constructor(readonly names = new Names<G>()) {} }`,
      give("the constructor", "N: Named<G>"),
    ],
    [
      "in a callback, for the function around it",
      `${NAMED}void Links; export function all<G>(gs: G[]): string[] { return gs.map((g) => named(g)); }`,
      give("`all`", "N: Named<G>"),
    ],
  ])("%s", (_, main, help) => {
    const lines = linesOf(main);
    expect(lines).toContain(NOTE);
    expect(lines.at(-1)).toBe(help);
  });
});

describe("a function with an instance parameter, used as a value (TS9018)", () => {
  const MAKE = `import { implicit, type Implicit } from "typesugar";
import type { Named } from "./graph.js";
class Maker { static of(a: string, N: Named<string> = implicit()): number { return N.nameOf(a).length; } }
function make(a: string, N: Named<string> = implicit()): number { return N.nameOf(a).length; }
declare function each(all: string[], f: (a: string) => number): number;
`;
  it.each([
    ["a variable", "const f: (a: string) => number = make;", "make"],
    ["an argument", 'each(["a"], make);', "make"],
    ["a static method", "const f: (a: string) => number = Maker.of;", "Maker.of"],
    ["a property", "const f: { g(a: string): number } = { g: make };", "make"],
    ["what a function gives", "const f = (): ((a: string) => number) => make;", "make"],
    [
      "what a generator gives",
      "function* f(): Generator<(a: string) => number> { yield make; }",
      "make",
    ],
    ["a value that is there", "const f: (a: string) => number = make!;", "make"],
    [
      "the first of two",
      "declare const g: (a: string) => number; const f: (a: string) => number = make || g;",
      "make",
    ],
    [
      "a type of which another member is no function",
      "const f: string | ((a: string) => number) = make;",
      "make",
    ],
    [
      "a type whose own parameter can be left out",
      "const f: (a: string, N?: Named<string>) => number = make;",
      "make",
    ],
    [
      "a satisfies in an argument that has the type",
      `declare function use(all: { list: Api[]; get(): Api }): void; type Api = { g(a: string): number };
use({ list: [{ g: (a) => a.length }, { g: make }], get: () => ({ g: (a: string) => a.length }) } satisfies { list: Api[]; get(): Api });`,
      "make",
    ],
    [
      "a satisfies in a place that has the type",
      "const f: { g(a: string): number } = { g: make } satisfies { g(a: string): number };",
      "make",
    ],
  ])("%s without it", (_, use, text) => {
    const [error, ...more] = said(MAKE + use);
    expect(more).toEqual([]);
    expect(error.text).toBe(text);
    expect(error.message).toContain(
      `[TS9018] \`${text}\` loses its instance \`N\` here. A call of it would throw`
    );
    expect(error.message).toContain(`= help: Write a function that calls it: (a) => ${text}(a)`);
  });
  it.each([
    [
      "with a type argument",
      "function pass<A>(g: (a: A) => string): void {} pass(show<string>);",
      "show<string>",
    ],
    ["in a promise's then", 'export const p = Promise.resolve("a").then(show);', "show"],
  ])("a generic function, %s", (_, use, text) => {
    const [error, ...more] = said(
      `${MAKE}function show<A>(a: A, N: Named<A> = implicit()): string { return N.nameOf(a); }\n${use}`
    );
    expect(more).toEqual([]);
    expect(error.text).toBe(text);
    expect(error.message).toContain("[TS9018]");
  });
  it("in a file that names neither `implicit` nor `Implicit`", () => {
    const files = {
      "graph.ts": GRAPH,
      "make.ts": MAKE.replace("function make", "export function make"),
      "main.ts": `import { make } from "./make.js";\nexport const f: (a: string) => number = make;\n`,
    };
    const [error, ...more] = transformAll(files, ["main.ts"]).located["main.ts"];
    expect(more).toEqual([]);
    expect(error.message).toContain("[TS9018] `make` loses its instance `N`");
  });
  it("an attribute in JSX", () => {
    const main = `${MAKE}declare global { namespace JSX { interface IntrinsicElements { row: { size(a: string): number } } } }
export const row = <row size={make} />;`;
    const { located } = transformAll({ "graph.ts": GRAPH, "main.tsx": main }, ["main.tsx"]);
    const [error, ...more] = located["main.tsx"];
    expect(more).toEqual([]);
    expect(error.text).toBe("make");
    expect(error.message).toContain("[TS9018]");
  });
  it("a place whose parameter has no name", () => {
    const [error] = said(
      `${MAKE}function first({ length }: string[], N: Named<string> = implicit()): number { return N.nameOf("") ? length : 0; }
const f: ({ length }: string[]) => number = first;`
    );
    expect(error.message).toContain("Write a function that calls it: (arg1) => first(arg1)");
  });
  it("a class", () => {
    const main = `import { implicit } from "typesugar";
import type { Named } from "./graph.js";
class Names<A> { constructor(readonly N: Named<A> = implicit()) {} }
function make<T>(C: new () => T): T { return new C(); }
make(Names<string>);`;
    const [error, ...more] = said(main);
    expect(more).toEqual([]);
    expect(error.text).toBe("Names<string>");
    expect(error.message).toContain(
      "[TS9018] `Names<string>` loses its instance `N` here. A call of it would throw"
    );
    expect(error.message).toContain(
      "= help: Pass a class that extends it: class extends Names<string> { constructor() { super(); } }"
    );
  });
  it.each([
    ["a variable of its own type", "const f = make; void f;"],
    ["a type that has it", "const f: (a: string, N: Named<string>) => number = make;"],
    [
      "a type that has it as one that a call fills in",
      "const f: (a: string, N?: Implicit<Named<string>>) => number = make;",
    ],
    ["a call", 'declare const n: Named<string>; make("a", n);'],
    ["a name in a type", "type T = typeof make;"],
    ["a comparison", "const same = make === undefined;"],
    [
      "the name of a property",
      "const o: { make: (a: string) => number } = { make: (a) => a.length }; void o.make;",
    ],
    // The value keeps its own type, with the parameter.
    [
      "satisfies",
      "const f = { g: make, all: [make] } satisfies { g(a: string): number; all: ((a: string) => number)[] }; void f;",
    ],
    [
      "satisfies, of the function itself",
      "const f = make satisfies (a: string) => number; void f;",
    ],
    ...[
      ["as const", "{ g: make } as const satisfies { g(a: string): number }"],
      ["one of two values", "{ g: c ? make : make } satisfies { g(a: string): number }"],
      ["one of two that are there", "{ g: make ?? make } satisfies { g(a: string): number }"],
      [
        "the last of two values",
        "{ g: c && make } satisfies { g: false | ((a: string) => number) }",
      ],
      ["what follows a comma", "{ g: (void c, make) } satisfies { g(a: string): number }"],
      ["what a function gives", "{ g: () => make } satisfies { g(): (a: string) => number }"],
      [
        "what a function returns",
        "{ g() { return make; } } satisfies { g(): (a: string) => number }",
      ],
      ["a class", "{ G: Names } satisfies { G: new () => object }"],
      [
        "an argument that decides the type of its place",
        "[Object.freeze({ g: make } satisfies Api), of(() => ({ g: make }) satisfies Api), of([{ g: make }] satisfies Api[])]",
      ],
      [
        "a function written there",
        "{ g: (a: string, N: Named<string> = implicit()) => N.nameOf(a).length } satisfies { g(a: string): number }",
      ],
    ].map(([name, value]) => [
      `satisfies, of ${name}`,
      `class Names { constructor(readonly N: Named<string> = implicit()) {} }
type Api = { g(a: string): number }; declare function of<T>(t: T): T;
declare const c: boolean; const f = ${value}; void [f, c, Names, of];`,
    ]),
    [
      "an overload that needs no instance",
      `declare function show(a: number): string;
declare function show(a: string, N?: Implicit<Named<string>>): string;
const f: (a: number) => string = show;`,
    ],
  ])("%s: nothing to report", (_, use) => {
    expect(said(MAKE + use)).toEqual([]);
  });
});
