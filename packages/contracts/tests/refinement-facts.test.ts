/**
 * Refinement facts come from the refined type's declaration, per program.
 *
 * Prover-level tests of `prover/refinement-index.ts`: a real on-disk project
 * (one `ts.Program`) whose files import the built `@typesugar/type-system`
 * (its published `.d.ts` carries the `@refinement` / `@widens` /
 * `@decidable` tags), plus two modules that each declare a refined `Pos`
 * with different facts.
 *
 * - built-in refined types work through the same path as user ones;
 * - a renamed import, a local alias and a generic alias keep the facts;
 * - two same-named refined types never share facts;
 * - widening is transitive and found by declaration identity;
 * - bad tags are reported, not silently dropped;
 * - a predicate is substituted on its syntax tree: a `$` in a string, regular
 *   expression or template literal, a property name or a nested binding is
 *   never the value (review of PR #120: `$.startsWith("$")` became a proof
 *   of `s.startsWith("s")`);
 * - unknown type arguments never compare equal when widening;
 * - `@decidable(...)` is recognised by checker identity (local re-exports),
 *   and a `@widens` name that is not a refined type is reported;
 * - derivation is cached per program, keyed by declaration.
 *
 * Executed transformer output is tested in refinement-identity.e2e.test.ts.
 */

// Compare TS nodes by identity (`a === b`), never `expect(node).toBe(...)`:
// on a mismatch vitest deep-compares the two nodes, which reach the whole
// program through their parent links.
import { describe, it, expect, afterAll } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { fileURLToPath } from "url";
// The built macros entry (as the transformer loads it), not ../src: source
// imports from this package go through the repo's typesugar vite plugin.
import {
  getRefinementDeclaration,
  resolveRefinement,
  refinementFacts,
  canWidenRefinement,
  tryProve,
  type RefinementUse,
} from "@typesugar/contracts/macros";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const FILES: Record<string, string> = {
  "src/a/pos.ts": `import type { Refined } from "@typesugar/type-system";
/**
 * @refinement $ > 0
 * @decidable compile-time
 */
export type Pos = Refined<number, "Pos">;
`,
  "src/b/pos.ts": `import type { Refined } from "@typesugar/type-system";
/** @refinement $ > 5 */
export type Gt5 = Refined<number, "Gt5">;
/**
 * @refinement $ > 10
 * @widens Gt5
 */
export type Pos = Refined<number, "Pos">;
`,
  "src/custom.ts": `import type { Refined, Positive as P } from "@typesugar/type-system";
/**
 * @refinement $ % 2 === 0
 * @widens P
 * @decidable decidable constant
 */
export type PositiveEven = Refined<number, "PositiveEven">;
/**
 * @refinement $ < 0
 * @widens Nope
 * @decidable sometimes
 */
export type Bad = Refined<number, "Bad">;
`,
  "src/dollar.ts": String.raw`import type { Refined } from "@typesugar/type-system";
/** @refinement $.startsWith("$") */
export type Dollars = Refined<string, "Dollars">;
/** @refinement /^\$\d+$/.test($) */
export type Price = Refined<string, "Price">;
/** @refinement $ !== ${"`"}$${"$"}{"$"}${"`"} && $.$ === 1 */
export type Tpl = Refined<{ $: number }, "Tpl">;
/** @refinement $.every(($) => $ > 0) */
export type AllPos = Refined<number[], "AllPos">;
/** @refinement $.every((x) => x < $.length) */
export type Captures = Refined<number[], "Captures">;
/** @refinement $.startsWith(${"$"}{P}) && $.length >= ${"$"}{ N } */
export type Pre<P extends string, N extends number> = Refined<string, "Pre">;
/** @refinement $ > ${"$"}{M} */
export type BadParam<N extends number> = Refined<number, "BadParam">;
/** @refinement $ > */
export type Unparsed = Refined<number, "Unparsed">;
/**
 * @refinement $.length > 0
 * @widens Lowercase
 */
export type LowerNonEmpty = Refined<string, "LowerNonEmpty">;
`,
  "src/reexport.ts": `export { decidable } from "@typesugar/contracts";
`,
  "src/redecorated.ts": `import type { Refined } from "@typesugar/type-system";
import { decidable } from "./reexport.js";
import * as C from "@typesugar/contracts";
/** @refinement $ > 0 */
@decidable("compile-time")
export type ViaReexport = Refined<number, "ViaReexport">;
/** @refinement $ > 0 */
@C.decidable("decidable", "linear")
export type ViaNamespace = Refined<number, "ViaNamespace">;
`,
  "src/local-decidable.ts": `import type { Refined } from "@typesugar/type-system";
function decidable(_level: string): any { return () => {}; }
/** @refinement $ > 0 */
@decidable("compile-time")
export type NotContracts = Refined<number, "NotContracts">;
`,
  "src/use.ts": `import type { Refined, Positive, Port, Vec, NonNegative, Finite, Email, Uuid } from "@typesugar/type-system";
import type { Dollars, Price, Tpl, AllPos, Captures, Pre, BadParam, Unparsed, LowerNonEmpty } from "./dollar.js";
import type { ViaReexport, ViaNamespace } from "./redecorated.js";
import type { NotContracts } from "./local-decidable.js";
import type { Positive as Pos2 } from "@typesugar/type-system";
import type { Pos as PosA } from "./a/pos.js";
import type { Pos as PosB } from "./b/pos.js";
import type { PositiveEven, Bad } from "./custom.js";
type Local = Positive;
type V3 = Vec<number, 3>;
type MyVec<N extends number> = Vec<string, N>;
export declare function f<N extends number, M extends number>(
  p: Positive,
  r: Pos2,
  l: Local,
  port: Port,
  nn: NonNegative,
  fin: Finite,
  v: Vec<number, 5>,
  v3: V3,
  mv: MyVec<7>,
  a: PosA,
  b: PosB,
  e: PositiveEven,
  bad: Bad,
  raw: Refined<number, "Positive">,
  n: number,
  vn: Vec<number, N>,
  vm: Vec<number, M>,
  vu: Vec<number, 3 | 4>,
  email: Email,
  uuid: Uuid,
  s: Dollars,
  price: Price,
  tpl: Tpl,
  xs: AllPos,
  x: Captures,
  pre: Pre<"a$b", 2>,
  badParam: BadParam<1>,
  unparsed: Unparsed,
  lower: LowerNonEmpty,
  viaReexport: ViaReexport,
  viaNamespace: ViaNamespace,
  notContracts: NotContracts
): void;
`,
};

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function makeProgram(): ts.Program {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "refinement-facts-")));
  dirs.push(dir);
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"), "dir");
  for (const [rel, content] of Object.entries(FILES)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return ts.createProgram(
    Object.keys(FILES).map((rel) => path.join(dir, rel)),
    {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      skipLibCheck: true,
      types: [],
      noEmit: true,
    }
  );
}

const program = makeProgram();
const checker = program.getTypeChecker();
const useFile = program.getSourceFiles().find((sf) => sf.fileName.endsWith("src/use.ts"))!;
const fn = useFile.statements.find(ts.isFunctionDeclaration)!;

function param(name: string): ts.ParameterDeclaration {
  return fn.parameters.find((p) => (p.name as ts.Identifier).text === name)!;
}

function useOf(name: string, prog = program): RefinementUse | undefined {
  const p = param(name);
  return resolveRefinement(prog, checker.getTypeAtLocation(p), p.type);
}

function factsOf(name: string): string[] {
  const use = useOf(name);
  return use ? refinementFacts(program, use, name).map((f) => f.predicate) : [];
}

describe("built-in refined types (tags in type-system's published .d.ts)", () => {
  it("Positive gives its predicate and those of every type it widens to", () => {
    const facts = factsOf("p");
    expect(facts[0]).toBe("p > 0 && Number.isFinite(p)");
    expect(facts).toContain("p >= 0 && Number.isFinite(p)"); // NonNegative
    expect(facts).toContain("p !== 0"); // NonZero
    expect(facts).toContain("Number.isFinite(p)"); // Finite
  });

  it("Port gets Int and Positive facts through @widens", () => {
    const facts = factsOf("port");
    expect(facts[0]).toBe("port >= 1 && port <= 65535");
    expect(facts).toContain("Number.isInteger(port)");
    expect(facts).toContain("port > 0 && Number.isFinite(port)");
  });

  it("carries the declared decidability and the type's name on each fact", () => {
    const [own] = refinementFacts(program, useOf("p")!, "p");
    expect(own).toMatchObject({ refinement: "Positive", decidability: "compile-time" });
  });

  it("a plain number gives nothing; an inline Refined<> has no declaration to read", () => {
    expect(useOf("n")).toBeUndefined();
    expect(useOf("raw")).toBeUndefined();
  });

  it("the prover uses the facts", () => {
    const use = useOf("port")!;
    const facts = refinementFacts(program, use, "x");
    expect(tryProve("x > 0", facts).proven).toBe(true);
    expect(tryProve("Number.isInteger(x)", facts).proven).toBe(true);
    expect(tryProve("x > 1", facts).proven).toBe(false);
  });
});

describe("aliases keep the facts", () => {
  it("a renamed import and a local alias resolve to Positive's declaration", () => {
    const declaration = useOf("p")!.refinement.declaration;
    expect(useOf("r")!.refinement.declaration === declaration).toBe(true);
    expect(useOf("l")!.refinement.declaration === declaration).toBe(true);
    expect(factsOf("r")[0]).toBe("r > 0 && Number.isFinite(r)");
    expect(factsOf("l")[0]).toBe("l > 0 && Number.isFinite(l)");
  });

  it("Vec<T, N> fills ${N} from a literal argument, through aliases", () => {
    expect(factsOf("v")).toEqual(["v.length === 5"]);
    expect(factsOf("v3")).toEqual(["v3.length === 3"]);
    expect(factsOf("mv")).toEqual(["mv.length === 7"]);
  });
});

describe("same-named refined types in two modules", () => {
  it("each keeps its own facts", () => {
    expect(factsOf("a")).toEqual(["a > 0"]);
    expect(factsOf("b")).toEqual(["b > 10", "b > 5"]);
    expect(useOf("a")!.refinement.declaration === useOf("b")!.refinement.declaration).toBe(false);
  });

  it("proves for one and not the other", () => {
    const a = refinementFacts(program, useOf("a")!, "x");
    const b = refinementFacts(program, useOf("b")!, "x");
    expect(tryProve("x > 5", a).proven).toBe(false);
    expect(tryProve("x > 5", b).proven).toBe(true);
  });

  it("neither widens to the other", () => {
    expect(canWidenRefinement(program, useOf("a")!, useOf("b")!)).toBe(false);
    expect(canWidenRefinement(program, useOf("b")!, useOf("a")!)).toBe(false);
  });
});

describe("widening", () => {
  it("follows @widens transitively, by declaration", () => {
    expect(canWidenRefinement(program, useOf("port")!, useOf("p")!)).toBe(true);
    expect(canWidenRefinement(program, useOf("port")!, useOf("fin")!)).toBe(true);
    expect(canWidenRefinement(program, useOf("p")!, useOf("nn")!)).toBe(true);
    expect(canWidenRefinement(program, useOf("nn")!, useOf("p")!)).toBe(false);
    expect(canWidenRefinement(program, useOf("p")!, useOf("port")!)).toBe(false);
  });

  it("is reflexive, and Vec lengths must match", () => {
    expect(canWidenRefinement(program, useOf("p")!, useOf("r")!)).toBe(true);
    expect(canWidenRefinement(program, useOf("v")!, useOf("v")!)).toBe(true);
    expect(canWidenRefinement(program, useOf("v")!, useOf("v3")!)).toBe(false);
  });

  it("never treats two unknown type arguments as equal", () => {
    // Vec<number, N> and Vec<number, M>: N and M are not literals, so nothing
    // says the lengths agree (both arguments used to read as `undefined`).
    expect(canWidenRefinement(program, useOf("vn")!, useOf("vm")!)).toBe(false);
    expect(canWidenRefinement(program, useOf("vn")!, useOf("vn")!)).toBe(false);
    expect(canWidenRefinement(program, useOf("vu")!, useOf("vn")!)).toBe(false);
    expect(canWidenRefinement(program, useOf("v")!, useOf("vn")!)).toBe(false);
    expect(canWidenRefinement(program, useOf("vn")!, useOf("v")!)).toBe(false);
  });

  it("a user type widens to a built-in named through a renamed import", () => {
    const facts = factsOf("e");
    expect(facts[0]).toBe("e % 2 === 0");
    expect(facts).toContain("e > 0 && Number.isFinite(e)");
    expect(canWidenRefinement(program, useOf("e")!, useOf("nn")!)).toBe(true);
    const { decidability, preferredStrategy } = useOf("e")!.refinement;
    expect({ decidability, preferredStrategy }).toEqual({
      decidability: "decidable",
      preferredStrategy: "constant",
    });
  });
});

describe("problems and caching", () => {
  it("reports an unresolved @widens name and a bad @decidable", () => {
    const bad = useOf("bad")!.refinement;
    expect(bad.predicate).toBe("$ < 0");
    expect(bad.widens.length).toBe(0);
    expect(bad.problems.some((p) => p.includes('"Nope"'))).toBe(true);
    expect(bad.problems.some((p) => p.includes('"sometimes"'))).toBe(true);
  });

  it("derives a declaration once per program, again for a new program", () => {
    const declaration = useOf("p")!.refinement.declaration;
    const first = getRefinementDeclaration(program, declaration);
    expect(getRefinementDeclaration(program, declaration) === first).toBe(true);
    const other = makeProgram();
    const otherUse = (() => {
      const sf = other.getSourceFiles().find((s) => s.fileName.endsWith("src/use.ts"))!;
      const f = sf.statements.find(ts.isFunctionDeclaration)!;
      const p = f.parameters[0];
      return resolveRefinement(other, other.getTypeChecker().getTypeAtLocation(p), p.type)!;
    })();
    expect(otherUse.refinement === first).toBe(false);
    expect(otherUse.refinement.predicate).toBe(first!.predicate);
  });
});

describe("predicates are substituted on the syntax tree", () => {
  it("built-in Email and Uuid keep their regular expressions intact", () => {
    expect(factsOf("email")).toEqual([String.raw`/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)`]);
    expect(factsOf("uuid")).toEqual([
      "/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uuid)",
    ]);
  });

  it("a $ inside a string literal is not the value, and proves nothing about it", () => {
    expect(factsOf("s")).toEqual(['s.startsWith("$")']);
    const facts = refinementFacts(program, useOf("s")!, "s");
    expect(tryProve('s.startsWith("s")', facts).proven).toBe(false);
    expect(tryProve('s.startsWith("$")', facts).proven).toBe(true);
  });

  it("a $ in a regular expression, a template literal or a property name stays", () => {
    expect(factsOf("price")).toEqual([String.raw`/^\$\d+$/.test(price)`]);
    expect(factsOf("tpl")).toEqual(['tpl !== `$${"$"}` && tpl.$ === 1']);
  });

  it("a $ bound by a nested function is that function's parameter", () => {
    expect(factsOf("xs")).toEqual(["xs.every(($) => $ > 0)"]);
  });

  it("drops a fact whose variable a nested binding would capture", () => {
    // `$.every((x) => x < $.length)` about `x` would read `x.every((x) => x < x.length)`.
    expect(factsOf("x")).toEqual([]);
    expect(refinementFacts(program, useOf("x")!, "ys").map((f) => f.predicate)).toEqual([
      "ys.every((x) => x < ys.length)",
    ]);
  });

  it("fills ${P} placeholders with literal arguments as literals, never as text", () => {
    expect(factsOf("pre")).toEqual(['pre.startsWith("a$b") && pre.length >= 2']);
  });

  it("reports a placeholder naming no type parameter, and a predicate that does not parse", () => {
    const bad = useOf("badParam")!.refinement;
    expect(bad.problems.some((p) => p.includes("${M}"))).toBe(true);
    expect(factsOf("badParam")).toEqual([]);
    const unparsed = useOf("unparsed")!.refinement;
    expect(unparsed.problems.some((p) => p.includes("not a single expression"))).toBe(true);
    expect(factsOf("unparsed")).toEqual([]);
  });
});

describe("@widens and @decidable resolve through the checker", () => {
  it("@widens naming a type that is not refined (TS's intrinsic Lowercase) is reported", () => {
    const lower = useOf("lower")!.refinement;
    expect(lower.widens.length).toBe(0);
    expect(lower.problems.some((p) => p.includes('"Lowercase"'))).toBe(true);
    expect(factsOf("lower")).toEqual(["lower.length > 0"]);
  });

  it("@decidable(...) imported through a local re-export or a namespace is recognised", () => {
    expect(useOf("viaReexport")!.refinement.decidability).toBe("compile-time");
    const ns = useOf("viaNamespace")!.refinement;
    expect({ d: ns.decidability, s: ns.preferredStrategy }).toEqual({
      d: "decidable",
      s: "linear",
    });
  });

  it("a local function that happens to be named decidable is not the attribute", () => {
    expect(useOf("notContracts")!.refinement.decidability).toBeUndefined();
  });
});
