/**
 * Extractor patterns from `Destructure` instances (match-extractors.ts).
 *
 * `Name(...)` in a pattern resolves a `Destructure<typeof Name, ...>`
 * instance from scope — the current file, the modules it imports, or the
 * module that declares `Name` — keyed by `Name`'s symbol. An instance with a
 * `@destructure` descriptor is inlined (zero cost); one without has its
 * `extract` called once. Every behavioural assertion runs the emitted code.
 */
import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as std from "@typesugar/std";

import "@typesugar/macros";
import "@typesugar/std/macros";

import { sharedPipeline } from "./shared-pipeline.js";

const here = path.dirname(fileURLToPath(import.meta.url));

interface Output {
  code: Record<string, string>;
  errors: string[];
  warnings: string[];
  exports: Record<string, unknown>;
}

/**
 * Transform several files (keys are relative names, `main.ts` is the entry),
 * transpile each to CommonJS and run `main.ts`, resolving `./x` to the other
 * files and `@typesugar/std` to the real package.
 */
function run(files: Record<string, string>): Output {
  const dir = path.resolve(here, "__destructure");
  const abs = (rel: string) => path.join(dir, rel);
  const byPath = new Map(Object.entries(files).map(([rel, text]) => [abs(rel), text]));
  const pipeline = sharedPipeline(byPath, abs("main.ts"), {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    skipLibCheck: true,
    lib: ["lib.es2023.d.ts"],
  });
  const code: Record<string, string> = {};
  const js: Record<string, string> = {};
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const rel of Object.keys(files)) {
    const r = pipeline.transform(abs(rel));
    code[rel] = r.code;
    for (const d of r.diagnostics ?? []) {
      const msg = String((d as { message?: string }).message ?? "");
      if ((d as { severity?: string }).severity === "error") errors.push(msg);
      else warnings.push(msg);
    }
    js[rel] = ts.transpileModule(r.code, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
  }
  const cache = new Map<string, Record<string, unknown>>();
  const load = (rel: string): Record<string, unknown> => {
    const hit = cache.get(rel);
    if (hit) return hit;
    const mod = { exports: {} as Record<string, unknown> };
    cache.set(rel, mod.exports);
    const req = (spec: string) => {
      if (spec === "@typesugar/std") return std;
      if (spec.startsWith("./")) return load(spec.slice(2).replace(/(\.js)?$/, ".ts"));
      throw new Error(`unexpected require(${spec})`);
    };
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    new Function("require", "exports", "module", js[rel])(req, mod.exports, mod);
    return mod.exports;
  };
  let exports: Record<string, unknown> = {};
  if (errors.length === 0) exports = load("main.ts");
  return { code, errors, warnings, exports };
}

type Fn = (...args: never[]) => unknown;

/** A product type and its zero-cost instance, as a library would ship them. */
const POINT = `
export interface Point { readonly x: number; readonly y: number }
export function Point(x: number, y: number): Point { return { x, y }; }
/**
 * @impl import("@typesugar/std").Destructure<typeof Point, Point, [number, number]>
 * @destructure always -> x, y
 */
export const destructurePoint = { extract: (p: Point): [number, number] => [p.x, p.y] };
`;

/** A hand-written extractor with real logic: no descriptor, so extract() runs. */
const EMAIL = `
export let calls = 0;
export function Email(user: string, domain: string): string { return user + "@" + domain; }
/** @impl import("@typesugar/std").Destructure<typeof Email, string, { user: string; domain: string }> */
export const destructureEmail = {
  extract(s: string): { user: string; domain: string } | undefined {
    calls++;
    const at = s.indexOf("@");
    return at > 0 ? { user: s.slice(0, at), domain: s.slice(at + 1) } : undefined;
  },
};
`;

describe("Destructure instance with a descriptor: inlined, no extract() call", () => {
  it("a product: Point(x, y) is two field reads", () => {
    const r = run({
      "main.ts": `import { match } from "@typesugar/std";
${POINT}
export const sum = (p: Point) => match(p).case(Point(x, y)).then(x + y);
`,
    });
    expect(r.errors).toEqual([]);
    expect(r.code["main.ts"]).toContain("const x = _p.x;");
    expect(r.code["main.ts"]).toContain("const y = _p.y;");
    expect(r.code["main.ts"]).not.toMatch(/extract\(|MatchError/);
    expect((r.exports.sum as Fn)({ x: 2, y: 3 } as never)).toBe(5);
  });

  it("only with a tag: an annotation alone isn't an instance", () => {
    const main = (tag: string): string => `import { match, type Destructure } from "@typesugar/std";
export interface Point { readonly x: number; readonly y: number }
export function Point(x: number, y: number): Point { return { x, y }; }
${tag}export const point: Destructure<typeof Point, Point, [number, number]> = {
  extract: (p) => [p.x, p.y],
};
export const sum = (p: Point) => match(p).case(Point(x, y)).then(x + y).else(0);
`;
    const tagged = run({ "main.ts": main("/** @impl */ ") });
    expect(tagged.errors).toEqual([]);
    expect((tagged.exports.sum as Fn)({ x: 2, y: 3 } as never)).toBe(5);
    expect(run({ "main.ts": main("") }).errors.join()).toContain(
      "no Destructure instance for Point is in scope"
    );
  });

  it("from the module that declares the constructor, with no import of the instance", () => {
    const r = run({
      "point.ts": POINT,
      "main.ts": `import { match } from "@typesugar/std";
import { Point } from "./point.js";
export const sum = (p: Point) => match(p).case(Point(x, y)).then(x * y);
`,
    });
    expect(r.errors).toEqual([]);
    expect(r.code["main.ts"]).not.toContain("destructurePoint");
    expect((r.exports.sum as Fn)({ x: 2, y: 3 } as never)).toBe(6);
  });

  it("in a match: switch too", () => {
    const r = run({
      "point.ts": POINT,
      "main.ts": `import "@typesugar/std/syntax/match";
import { Point } from "./point.js";
export function sum(p: Point): number {
  match: switch (p) {
    case Point(x, y):
      return x + y;
  }
}
`,
    });
    expect(r.errors).toEqual([]);
    expect(r.code["main.ts"]).toMatch(
      // The one case covers the type, so it is the default (PEP-060 item 3: TypeScript sees the switch end).
      /switch \(true\) \{\s*default: \{\s*const x = p\.x;\s*const y = p\.y;/
    );
    expect((r.exports.sum as Fn)({ x: 4, y: 5 } as never)).toBe(9);
  });

  it('a variant test from the descriptor: `kind = "circle"`', () => {
    const r = run({
      "main.ts": `import { match } from "@typesugar/std";
type Shape = { kind: "circle"; r: number } | { kind: "square"; s: number };
declare function Circle(r: number): Shape;
declare function Square(s: number): Shape;
/** @impl import("@typesugar/std").Destructure<typeof Circle, Shape, number>
 * @destructure kind = "circle" -> r */
export const destructureCircle = { extract: (s: Shape) => (s.kind === "circle" ? s.r : undefined) };
/** @impl import("@typesugar/std").Destructure<typeof Square, Shape, number>
 * @destructure kind = "square" -> s */
export const destructureSquare = { extract: (s: Shape) => (s.kind === "square" ? s.s : undefined) };
export const area = (sh: Shape) => match(sh).case(Circle(r)).then(3 * r * r).case(Square(s)).then(s * s);
`,
    });
    expect(r.errors).toEqual([]);
    expect(r.code["main.ts"]).toContain('_sh.kind === "circle"');
    expect(r.code["main.ts"]).not.toContain("extract(");
    const area = r.exports.area as Fn;
    expect(area({ kind: "circle", r: 2 } as never)).toBe(12);
    expect(area({ kind: "square", s: 3 } as never)).toBe(9);
  });
});

describe("Destructure instance without a descriptor: extract() once, result destructured", () => {
  it("fluent: the instance is called once per test and imported where it lives", () => {
    const r = run({
      "email.ts": EMAIL,
      "main.ts": `import { match } from "@typesugar/std";
import { Email } from "./email.js";
export const user = (s: string) => match(s).case(Email({ user, domain })).then(user + "/" + domain).else("?");
`,
    });
    expect(r.errors).toEqual([]);
    expect(r.code["main.ts"]).toMatch(/import \{ destructureEmail \} from "\.\/email\.js"/);
    expect(r.code["main.ts"]).toContain("destructureEmail.extract(");
    expect((r.exports.user as Fn)("ann@example.org" as never)).toBe("ann/example.org");
    expect((r.exports.user as Fn)("nope" as never)).toBe("?");
  });

  it("match: switch: extract() runs once per case tested", () => {
    const r = run({
      "email.ts": EMAIL,
      "main.ts": `import "@typesugar/std/syntax/match";
import { Email, calls } from "./email.js";
export function who(s: string): string {
  match: switch (s) {
    case Email({ user }):
      return user;
    default:
      return "?";
  }
}
export const callCount = () => calls;
`,
    });
    expect(r.errors).toEqual([]);
    expect(r.code["main.ts"]).toMatch(
      /case \(_ext = destructureEmail\.extract\(s\)\) !== undefined: \{\s*const \{ user \} = _ext;/
    );
    expect((r.exports.who as Fn)("bo@x.io" as never)).toBe("bo");
    expect((r.exports.who as Fn)("bad" as never)).toBe("?");
    expect((r.exports.callCount as Fn)()).toBe(2);
  });
});

describe("resolution", () => {
  it("is keyed by the constructor's symbol: another Point has no instance", () => {
    const r = run({
      "point.ts": POINT,
      "main.ts": `import { match } from "@typesugar/std";
class Point { constructor(public x: number) {} }
export const f = (p: unknown) => match(p).case(Point(q)).then(q).else(null);
`,
    });
    expect(r.errors).toEqual([]);
    // The local class is a type-constructor pattern (instanceof), as before.
    expect(r.code["main.ts"]).toContain("instanceof Point");
  });

  it("reports a malformed descriptor", () => {
    const r = run({
      "main.ts": `import { match } from "@typesugar/std";
declare function Wrap(v: number): number;
/** @impl import("@typesugar/std").Destructure<typeof Wrap, number, number>
 * @destructure maybe -> self */
export const destructureWrap = { extract: (n: number) => n };
export const f = (n: number) => match(n).case(Wrap(v)).then(v).else(0);
`,
    });
    expect(r.errors).toEqual([
      expect.stringContaining('descriptor of destructureWrap is invalid: unknown test "maybe"'),
    ]);
  });

  it("reports binding more values than the extractor yields", () => {
    const r = run({
      "point.ts": POINT,
      "main.ts": `import { match } from "@typesugar/std";
import { Point } from "./point.js";
export const f = (p: Point) => match(p).case(Point(a, b, c)).then(a).else(0);
`,
    });
    expect(r.errors).toEqual([
      expect.stringContaining("binds 3 values, but its extractor yields 2"),
    ]);
  });
});

describe("a call pattern with no Destructure instance (review round 2)", () => {
  it("a class with several arguments is an error, not a silent one-argument instanceof", () => {
    const r = run({
      "main.ts": `import { match } from "@typesugar/std";
class Money { constructor(public amount: number, public cur: string) {} }
const c = "outer";
export const f = (m: Money) => match(m).case(Money(a, c)).then(\`\${a}\${c}\`).else("");
`,
    });
    expect(r.errors).toEqual([
      expect.stringMatching(/Money\(\.\.\.\) has 2 arguments.*no Destructure instance/s),
    ]);
  });

  it("a callee that is not a class (an interface plus a declared function) is an error", () => {
    const r = run({
      "main.ts": `import { match } from "@typesugar/std";
interface Pt { x: number; y: number }
declare function Pt(x: number, y: number): Pt;
export const f = (q: Pt) => match(q).case(Pt(p)).then(p.x).else(0);
`,
    });
    expect(r.errors).toEqual([expect.stringMatching(/Pt is not a class.*instanceof/s)]);
  });

  it("a class or built-in with one argument is still a type test that binds the value", () => {
    const r = run({
      "main.ts": `import { match } from "@typesugar/std";
class Money { constructor(public amount: number) {} }
export const f = (v: Money | Date | string) =>
  match(v).case(Money(m)).then(m.amount).case(Date(d)).then(d.getTime()).case(String(s)).then(s.length).else(-1);
`,
    });
    expect(r.errors).toEqual([]);
    const f = r.exports.f as (v: unknown) => number;
    expect(f(new Date(5))).toBe(5);
    expect(f("abc")).toBe(3);
  });
});

describe("the built-in extractors are @typesugar/fp's instances", () => {
  it("Some/None from @typesugar/fp: inlined from fp's .d.ts, no import of the instances", () => {
    const r = run({
      "main.ts": `import { match } from "@typesugar/std";
import { Some, None, type Option } from "@typesugar/fp";
export const f = (o: Option<number>) => match(o).case(Some(v)).then(v + 1).case(None).then(0);
`,
    });
    expect(r.errors).toEqual([]);
    // fp's Option is @opaque (an interface to the checker), so `_o != null`
    // doesn't narrow it: the binding is asserted to the payload type that
    // destructureSome's `extract` declares. Some/None cover Option, so the
    // None arm has no test and there is no MatchError.
    expect(r.code["main.ts"]).toContain(
      "if (_o != null) {\n        const v = _o as unknown as number;\n        return v + 1;\n    }\n    return 0;\n})();"
    );
    expect(r.code["main.ts"]).not.toContain("destructure");
    expect((r.exports.f as Fn)(4 as never)).toBe(5);
    expect((r.exports.f as Fn)(null as never)).toBe(0);
  });

  it("Valid/Invalid from @typesugar/fp, exhaustive with no .else()", () => {
    const r = run({
      "main.ts": `import { match } from "@typesugar/std";
import { Valid, Invalid, type Validated } from "@typesugar/fp";
export const f = (v: Validated<string, number>) =>
  match(v).case(Valid(n)).then(n * 2).case(Invalid(e)).then(e.length);
`,
    });
    expect(r.errors).toEqual([]);
    expect(r.code["main.ts"]).toContain('"value" in _v');
    expect((r.exports.f as Fn)({ value: 21 } as never)).toBe(42);
    expect((r.exports.f as Fn)({ error: "bad" } as never)).toBe(3);
  });

  it("a guard and a nested literal still combine with the inlined test", () => {
    const r = run({
      "main.ts": `import { match } from "@typesugar/std";
import { Some, type Option } from "@typesugar/fp";
export const f = (o: Option<number>) =>
  match(o).case(Some(0)).then("zero").case(Some(n)).if(n > 0).then("pos").else("other");
`,
    });
    expect(r.errors).toEqual([]);
    const f = r.exports.f as Fn;
    expect(f(0 as never)).toBe("zero");
    expect(f(5 as never)).toBe("pos");
    expect(f(-5 as never)).toBe("other");
    expect(f(null as never)).toBe("other");
  });

  it("a zero-argument extractor called with arguments is an error", () => {
    const r = run({
      "main.ts": `import { match } from "@typesugar/std";
import { Nil, type List } from "@typesugar/fp";
export const f = (l: List<number>) => match(l).case(Nil(v)).then(v).else(0);
`,
    });
    expect(r.errors).toEqual([expect.stringContaining("zero-arg extractor")]);
  });

  it("a name-alike with no instance is not an extractor any more (it was name-based)", () => {
    const r = run({
      "main.ts": `import { match } from "@typesugar/std";
type O = { _tag: "Some"; value: number } | { _tag: "None" };
class Some { constructor(public value: number) {} }
export const f = (o: O | Some) => match(o).case(Some(s)).then(1).else(0);
`,
    });
    expect(r.errors).toEqual([]);
    expect(r.code["main.ts"]).toContain("instanceof Some");
  });
});

// PEP-060 item 13: an instance's typeclass is std's `Destructure` by
// declaration, not by the spelling `Destructure` (on main, the annotation was
// compared by name: a renamed import was not an instance).
describe("Destructure instances by typeclass identity", () => {
  it("an annotation through a renamed import of std's Destructure is an instance", () => {
    const r = run({
      "main.ts": `import { match, type Destructure as Extractor } from "@typesugar/std";
export interface Point { readonly x: number; readonly y: number }
export function Point(x: number, y: number): Point { return { x, y }; }
/** @impl */ export const destructurePoint: Extractor<typeof Point, Point, [number, number]> = {
  extract: (p: Point): [number, number] => [p.x, p.y],
};
export const sum = (p: Point) => match(p).case(Point(x, y)).then(x + y).else(0);
`,
    });
    expect(r.errors).toEqual([]);
    expect(r.code["main.ts"]).toContain("destructurePoint.extract(");
    expect((r.exports.sum as Fn)({ x: 2, y: 3 } as never)).toBe(5);
  });
});
