/**
 * The ways to make a refined value (PEP-069 Wave 2).
 *
 * The prover removes a check because a type says it holds, so a value that
 * gets the type without a check is an error, `unsafeRefine` excepted. One file
 * per case, all in one program (see helpers/contract-project.ts).
 */

import * as ts from "typescript";
import { describe, it, expect, afterAll, beforeAll } from "vitest";
import * as contracts from "@typesugar/contracts";
import { contractsReportFor } from "@typesugar/core";
import { ContractProject } from "./helpers/contract-project.js";

const HEADER = `import "@typesugar/contracts/syntax";
import { unsafeRefine, widen, widenTo, Positive, NonNegative, Negative, Byte, Vec } from "@typesugar/type-system";
import type { Refined, Finite } from "@typesugar/type-system";
import * as TS from "@typesugar/type-system";
import { widen as wider } from "@typesugar/contracts/refined";
interface Config { name: string; level: Positive }
type P = Positive;
type Untagged = Refined<number, "Untagged">;
/** @refinement $ > 100 */
type Large = Refined<number, "Large">;
declare const n: number;
declare const pos: Positive;
declare const neg: Negative;
declare const any: any;
declare const anys: any[];
declare const loose: { name: string; level: any };
declare const record: Record<string, any>;
declare function take(x: Positive): void;
declare function takes(first: string, ...rest: Positive[]): void;
declare function configure(c: Config): void;
declare let current: Positive;
declare const holder: { level: Positive };
interface Circle { kind: "circle"; radius: Positive }
interface Square { kind: "square"; side: number }
interface Plain { kind: "plain"; radius: number }
class Base { level: Positive = Positive.refine(1); }
class Sub extends Base { extra = 1; }
interface Row { id: Positive; name: string }
interface Page { items: Row[] }
declare function tagged(parts: TemplateStringsArray, x: Positive): void;
declare const anyStream: AsyncIterable<any>;
declare const byNumber: { [x: \`d-\${string}\`]: number };
import { Again } from "./again.js";
`;

const CAST = /casts to the refined type/;
const ANY = /has type any, or holds one/;
const CHANGE = /to one that nothing checks/;
const BESIDE = /the any beside it/;
const WIDEN = /does not widen to/;
const UNDECIDED = /cannot be decided/;

/** Statement → the one error it gives. */
const REJECTED: Record<string, [statement: string, message: RegExp]> = {
  "a cast": ["export const v = 5 as Positive;", CAST],
  "a cast in angle brackets": ["export const v = <Positive>5;", CAST],
  "a cast through unknown": ["export const v = n as unknown as Positive;", CAST],
  "a cast through any": ["export const v = n as any as Positive;", CAST],
  "a cast to another name of the type": ["export const v = n as P;", CAST],
  "a cast to a namespace's type": ["export const v = n as TS.Positive;", CAST],
  "a cast to an untagged refined type": ["export const v = n as Untagged;", CAST],
  "a cast to a union": ["export const v = n as Positive | undefined;", CAST],
  "a cast to a refined array": ["export const v = [1, 2] as Positive[];", CAST],
  "a cast to a tuple": ['export const v = ["a", 1] as [string, Positive];', CAST],
  "a cast to an object": ['export const v = { name: "a", level: 1 } as Config;', CAST],
  "a cast of parsed JSON": ['export const v = JSON.parse("{}") as Config;', CAST],
  "a cast to a promise": ["export const v = Promise.resolve(1) as Promise<Positive>;", CAST],
  "a cast to a Vec": ["export const v = [1] as unknown as Vec<number, 3>;", CAST],
  "a cast between refined types": ["export const v = neg as unknown as Positive;", CAST],
  "a cast in a generic": [
    "export function make<T extends Positive>(v: number): T { return v as T; }",
    CAST,
  ],
  "a cast of nothing to an object": ["export const v = {} as Config;", CAST],
  "a cast of an object that may lack the part": [
    "export const f = (c: Partial<Config>) => c as Config;",
    CAST,
  ],
  "a cast from a union with a plain number": [
    "export const f = (x: number | Positive) => x as Positive;",
    CAST,
  ],
  "a cast whose part is a number in one member": [
    "export const f = (s: { radius: number } | Circle) => s as Circle;",
    CAST,
  ],
  "a cast of a tuple with a number in it": [
    "export const f = (s: [Positive, number]) => s as Positive[];",
    CAST,
  ],
  // Nothing has tested the tag, so the value may be any member (second review).
  "a cast to a member whose part is a number in another": [
    "export const f = (s: Circle | Plain) => (s as Circle).radius;",
    CAST,
  ],
  "a cast to the ok member of a result": [
    "type R = { ok: true; v: Positive } | { ok: false; v: number }; export const f = (r: R) => (r as { ok: true; v: Positive }).v;",
    CAST,
  ],
  "a cast by an optional tag": [
    'type R = { err?: undefined; v: Positive } | { err: "x"; v: number }; export const f = (r: R) => (r as { err?: undefined; v: Positive }).v;',
    CAST,
  ],
  "a cast to one brand of two": [
    "export const f = (x: Positive | Negative) => x as Positive;",
    CAST,
  ],
  "a cast of an async iterable": [
    "export async function* g() { yield -5; } export const v = g() as AsyncIterable<Positive>;",
    CAST,
  ],
  "a cast of template-literal keys": [
    "export const v = byNumber as { [x: `d-${string}`]: Positive };",
    CAST,
  ],
  "a cast of number keys": [
    "export const f = (r: Record<number, number>) => r as Record<number, Positive>;",
    CAST,
  ],
  "a cast of a tuple with a rest in the middle": [
    "export const f = (t: [string, ...Positive[], number]) => t as [string, Positive];",
    CAST,
  ],
  "a cast to a set": ["export const v = new Set([1]) as Set<Positive>;", CAST],
  "a write through a cast": ["(current as number) = -5;", CHANGE],
  "a write through a cast to any": ["(current as any) = -5;", CHANGE],
  "a write to a property through a cast": ["(holder.level as number) = -5;", CHANGE],
  "a compound write through a cast": ["(current as number) -= 5;", CHANGE],
  "a decrement through a cast": ["(current as number)--;", CHANGE],
  "a destructuring through a cast": ["[(current as number)] = [-5];", CHANGE],
  "an object destructuring through a cast": ["({ a: (current as number) } = { a: -5 });", CHANGE],
  "a loop that destructures through a cast": [
    "for ([current as number] of [[-5]]) take(current);",
    CHANGE,
  ],
  "a write if missing through a cast": [
    "export let v: Positive | undefined; (v as number | undefined) ??= -5;",
    CHANGE,
  ],
  "a write to an element through a cast": [
    "export const v = [pos]; (v[0] as number) = -5;",
    CHANGE,
  ],
  "for await over any": [
    "export const f = async () => { for await (current of anyStream) take(current); };",
    ANY,
  ],
  "for await over promises of any": [
    "export const f = async () => { for await (current of [Promise.resolve(any)]) take(current); };",
    ANY,
  ],
  "any in a tagged template": ["tagged`a${any}`;", ANY],
  "any spread through call": ["take.call(null, ...(any as [any]));", ANY],
  "an async iterable of any": ["export const v: AsyncIterable<Positive> = anyStream;", ANY],
  "rows of parsed JSON": ["export const v: Row[] = JSON.parse('[]');", ANY],
  "a cast to rows of parsed JSON": ["export const v = JSON.parse('[]') as Row[];", CAST],
  "rows returned from an async function": [
    "export async function f(): Promise<Row[]> { return await any; }",
    ANY,
  ],
  "a page of rows": ["export const v: Page = any;", ANY],
  "rows mapped from any": ["export const v: Row[] = anys.map((r) => r);", ANY],
  "rows mapped from any, spread": ["export const v: Row[] = anys.map((r) => ({ ...r }));", ANY],
  "rows mapped from any, with a number": [
    "export const v: Row[] = anys.map((r) => ({ ...r, id: -5 }));",
    BESIDE,
  ],
  "rows mapped from any, one of two ways wrong": [
    'export const v: Row[] = anys.map((r) => { if (r.x) return { id: -5, name: "" }; return { ...r, id: pos }; });',
    BESIDE,
  ],
  "rows mapped from any, by a function elsewhere": [
    "const f = (r: any) => ({ ...r }); export const v: Row[] = anys.map(f);",
    ANY,
  ],
  "rows mapped from parsed JSON, with a number": [
    "export const v: Row[] = JSON.parse('[]').map((r: any) => ({ ...r, id: -5 }));",
    BESIDE,
  ],
  "rows mapped from parsed JSON as they are, then filtered": [
    "export const v: Row[] = JSON.parse('[]').map((r: any) => ({ ...r })).filter(Boolean);",
    ANY,
  ],
  "rows mapped from any with a number, then sorted": [
    "export const v: Row[] = anys.map((r) => ({ ...r, id: -5 })).sort((a, b) => a.id - b.id);",
    BESIDE,
  ],
  "rows flat-mapped from any, one of two ways wrong": [
    "export const v: Row[] = anys.flatMap((r) => (r.x ? [{ ...r, id: pos }] : [{ ...r, id: -5 }]));",
    BESIDE,
  ],
  "rows flat-mapped from any, by lists nobody looked at": [
    "export const v: Row[] = anys.flatMap((r) => [...r.rows]);",
    ANY,
  ],
  "rows made by Array.from, with a number": [
    "export const v: Row[] = Array.from(anys, (r) => ({ ...r, id: -5 }));",
    BESIDE,
  ],
  "filtered rows of parsed JSON": [
    "export const v: Row[] = JSON.parse('[]').filter((r: any) => r.id > 0);",
    ANY,
  ],
  "a number spread after any": [
    "const over = { level: -5 }; export const v: Config = { ...any, ...over };",
    BESIDE,
  ],
  "a number that may be there, spread after any and the refined property": [
    "declare const over: { level?: number }; export const v: Config = { ...any, level: pos, ...over };",
    BESIDE,
  ],
  "a cast of a number spread after any": [
    "const over = { level: -5 }; export const v = { ...any, ...over } as Config;",
    BESIDE,
  ],
  "a getter of a number beside any that is spread": [
    "export const v: Config = { ...any, get level() { return -5; } };",
    ANY,
  ],
  "any spread over the refined property": ["export const v: Config = { level: pos, ...any };", ANY],
  "a number beside any that is spread": ["export const v: Config = { ...any, level: -5 };", BESIDE],
  "a new array filled with a number": [
    "export const v: Positive[] = new Array(3).fill(-5);",
    BESIDE,
  ],
  "a new array filled with any": ["export const v: Positive[] = Array(3).fill(any);", ANY],
  "a new array of what is not a length": ["export const v: Positive[] = new Array(any);", ANY],
  "a loop over numbers through a cast": ["for ((current as number) of [-5]) take(pos);", CHANGE],
  "a loop over any": ["for (current of any) take(current);", ANY],
  "a loop over an array of any": ["for (current of anys) take(current);", ANY],
  "a loop that sets a property": ["for (holder.level of anys) take(pos);", ANY],
  "Array.from of any": ["export const v = Array.from<Positive>(any);", ANY],
  "any as an iterable": ["export const v: Iterable<Positive> = any;", ANY],
  "any as an array-like": ["export const v: ArrayLike<Positive> = any;", ANY],
  "an array of any as an iterable": ["export const v: Iterable<Positive> = anys;", ANY],
  "a set of any": ["export const v = new Set<Positive>(any);", ANY],
  "any through call": ["take.call(null, any);", ANY],
  "any through call, in parentheses": ["(take.call)(null, any);", ANY],
  "any through bind": ["take.bind(null, any)();", ANY],
  "widen from a module exported by name": ["export const v = Again.widen<Positive>(neg);", WIDEN],
  "widen by its string name": ['export const v = TS["widen"]<Positive>(neg);', WIDEN],
  "widen taken out of the module": [
    "const { widen: pulled } = TS; export const v = pulled<Positive>(neg);",
    /must be called where/,
  ],
  "widen put in an object": ["export const kit = { widen };", /must be called where/],
  "widen by import equals": [
    "import other = TS.widen; export const v = other<Positive>(neg);",
    WIDEN,
  ],
  "widen from a dynamic import": [
    'export const v = async () => (await import("@typesugar/type-system")).widen<Positive>(neg);',
    WIDEN,
  ],
  "any as an argument": ["take(any);", ANY],
  "any in a rest argument": ['takes("a", pos, any);', ANY],
  "any spread into arguments": ['takes("a", ...anys);', ANY],
  "any as an initialiser": ["export const v: Positive = any;", ANY],
  "any assigned": ["export let v = pos; v = any;", ANY],
  "any assigned if missing": ["export let v: Positive | undefined; v ??= any;", ANY],
  "any assigned to a property": ["export const c = {} as { level?: P }; c.level = any;", ANY],
  "any returned": ["export function f(): Positive { return any; }", ANY],
  "any returned by an arrow": ["export const f = (): Positive => any;", ANY],
  "any returned by an async function": [
    "export async function f(): Promise<Positive> { return any; }",
    ANY,
  ],
  "any yielded": ["export function* f(): Generator<Positive> { yield any; }", ANY],
  "any as a default": ["export function f(x: Positive = any) { return x; }", ANY],
  "any as a property": ['configure({ name: "a", level: any });', ANY],
  "any as a shorthand property": [
    'export function f(level: any) { configure({ name: "a", level }); }',
    ANY,
  ],
  "any in an array": ["export const v: Positive[] = [any];", ANY],
  "an array of any": ["export const v: Positive[] = anys;", ANY],
  "an object with an any property": ["configure(loose);", ANY],
  "an object spread with any in it": ["configure({ ...loose });", ANY],
  "a record of any": ["configure({ name: record.name, level: record.level });", ANY],
  "any where the parameter is a whole object": ["configure(any);", ANY],
  "any behind parentheses and !": ["take((any)!);", ANY],
  increment: ["export let v = pos; v++;", CHANGE],
  decrement: ["export let v = pos; --v;", CHANGE],
  "widen the wrong way": ["export const v = widen<Positive>(neg);", WIDEN],
  "widen to a narrower type": ["export const v = widen<Positive>(NonNegative.refine(5));", WIDEN],
  "widen, imported from contracts": ["export const v = wider<Positive>(neg);", WIDEN],
  "widen from a namespace": ["export const v = TS.widen<Positive>(neg);", WIDEN],
  "widen from a union": [
    "export const f = (x: Positive | Negative) => widen<NonNegative>(x);",
    WIDEN,
  ],
  "widen to a tagged type of the project's": ["export const v = widen<Large>(pos);", WIDEN],
  "widen from an untagged type": [
    "export const f = (x: Untagged) => widen<Positive>(x);",
    UNDECIDED,
  ],
  "widen in a generic": [
    "export const f = <T extends Refined<number, string>>(x: T) => widen<Positive>(x);",
    UNDECIDED,
  ],
  "widen as a value": ["export const v = [neg].map(widen<Positive>);", /must be called where/],
  "widenTo the wrong way": ["export const v = widenTo(neg, Positive);", WIDEN],
};

const ACCEPTED: Record<string, string> = {
  "the checked constructors": `export const v = [Positive.refine(1), Positive.from(n), Positive.safe(n)];
export function f(x: number): Positive | undefined { return Positive.is(x) ? x : undefined; }`,
  "unsafeRefine, however it is imported":
    "export const v = [unsafeRefine<Positive>(n), TS.unsafeRefine<P>(n)]; take(unsafeRefine<P>(5));",
  "a cast to what it already is": "export const v = pos as Positive; export const w = pos as P;",
  "a cast after a test": "export const f = (x: number) => (Positive.is(x) ? (x as Positive) : 0);",
  "a cast to the member of a union that has it":
    "export const f = (s: Circle | Square) => (s as Circle).radius;",
  "a cast after a test of the tag":
    "export const f = (s: Circle | Plain) => { const { kind } = s; return kind === 'circle' ? (s as Circle).radius : 0; };",
  "a cast to a subclass, with the part inherited":
    "export const f = (b: Base) => (b as Sub).extra;",
  "a cast that drops undefined, like !":
    "export const f = (p: Positive | undefined) => p as Positive;",
  "a cast of a filtered array":
    "export const f = (ps: (Positive | undefined)[]) => ps.filter((p) => p !== undefined) as Positive[];",
  "a cast of an array filtered by Boolean":
    "export const f = (ps: (Positive | undefined)[]) => ps.filter(Boolean) as Positive[];",
  "a cast that a test of the tag narrowed":
    "export const f = (s: Circle | Plain) => (s.kind === 'circle' ? (s as Circle).radius : 0);",
  "parsed JSON with its refined property checked":
    "export const f = (raw: any): Config => ({ ...raw, level: Positive.refine(raw.level) });",
  "rows with their refined property checked":
    "export const v: Row[] = anys.map((r) => ({ ...r, id: Positive.refine(r.id) })); export const w: Row[] = anys.map((r) => { const id = Positive.refine(r.id); return { ...r, id }; });",
  "rows of parsed JSON with their refined property checked":
    "export const v: Row[] = JSON.parse('[]').map((r: any) => ({ ...r, id: Positive.refine(r.id) })); export const f = async (r: Response): Promise<Row[]> => (await r.json()).map((r: any) => ({ ...r, id: Positive.refine(r.id) }));",
  "checked rows, filtered and sorted":
    "export const v: Row[] = anys.map((r) => ({ ...r, id: Positive.refine(r.id) })).filter((r) => r.name).sort((a, b) => a.id - b.id);",
  "checked rows from flatMap and Array.from":
    "export const v: Row[] = anys.flatMap((r) => (r.id > 0 ? [{ ...r, id: Positive.refine(r.id) }] : [])); export const w: Row[] = Array.from(anys, (r) => ({ ...r, id: Positive.refine(r.id) }));",
  "rows made by a function that returns rows":
    "const toRow = (r: any): Row => ({ ...r, id: Positive.refine(r.id) }); export const v: Row[] = any.map(toRow); export const w: Row[] = anys.map(toRow);",
  "typed properties spread after any":
    "export const v: Config = { ...any, ...holder }; export const w: Config = { ...any, level: pos, ...{ name: 'b' } };",
  "a property taken out of any, and tested":
    "export const f = (raw: any) => { const { level } = raw; if (Positive.is(level)) take(level); };",
  "a new array":
    "export const v: Positive[] = new Array(3); export const w: Positive[] = new Array(); export const x: Positive[] = Array(3).fill(pos);",
  "a new array by another name":
    "class Rows extends Array<any> {} export const v: Positive[] = new Rows(3); const Arr = Array<any>; export const w: Positive[] = new Arr(3);",
  "destructuring of refined values":
    "[current] = [pos]; ({ level: current } = holder); [(current as Positive)] = [pos];",
  "a stream of refined values":
    "export async function f(s: AsyncIterable<Positive>) { for await (current of s) take(current); }",
  "writes of refined values":
    "current = pos; (current as Positive) = pos; for (current of [pos]) take(current); take.call(null, pos);",
  "a write through a cast to what holds none": "let k = 1; (k as any) = 2; for (k of anys) k++;",
  "a cast away from a refined type":
    "export const v = pos as number; export const w = pos as unknown;",
  "as const": "export const v = [pos] as const;",
  "a cast to a type that holds none": "export const v = JSON.parse('1') as { a: number };",
  "any where no refined type is wanted":
    "export const v: number = any; export const w: unknown = any; console.log(any);",
  "a refined value and any beside it":
    "export const v: { level: Positive; rest: any } = { level: pos, rest: any };",
  "an error value nothing resolves": "export const v = Vec.from([1, 2]);",
  widen: `export const v = widen<NonNegative>(pos);
export const x = wider<NonNegative>(Positive.refine(5));`,
  "widen through another type": "export const v = widen<Finite>(Byte.refine(5));",
  "widen from a union of types that do":
    "export const f = (x: Positive | Byte) => widen<NonNegative>(x);",
  "widen to the same type": "export const v = widen<Positive>(pos);",
  widenTo: "export const v = widenTo(pos, NonNegative); export type W = typeof widen;",
};

// JSX compares what a component is given in the same way.
const JSX = `declare global { namespace JSX { interface Element {} interface ElementAttributesProperty { props: {} } } }
interface Props { size: Positive; label?: string }
declare function Gauge(p: Props): JSX.Element;
declare const any: any;
`;

const slug = (name: string) => name.replace(/[^a-z]+/gi, "-");
const files: Record<string, string> = {
  "erased.ts": `import { unsafeRefine, widen } from "@typesugar/type-system";
import type { NonNegative, Port, Positive } from "@typesugar/type-system";
export const port = unsafeRefine<Port>(80);
const assume = unsafeRefine<Positive>;
export const kept: Positive = assume(-1);
`,
  "again.ts": `export * as Again from "@typesugar/type-system";
`,
  "opted-out.ts": `"use no typesugar";
import type { Positive } from "@typesugar/type-system";
export const v = 5 as Positive;
`,
  "jsx-any.tsx": `import { Positive } from "@typesugar/type-system";
${JSX}export const v = <Gauge {...any} />;
`,
  "jsx-checked.tsx": `import { Positive } from "@typesugar/type-system";
${JSX}export const v = <Gauge {...any} size={Positive.refine(1)} />;
`,
  // No import of the type, or of anything typesugar.
  "far.ts": `import { near } from "./near.js";
near.set(JSON.parse("5"));
`,
  "near.ts": `import type { Positive } from "@typesugar/type-system";
export const near = { set(x: Positive): void {} };
`,
};
for (const [name, [statement]] of Object.entries(REJECTED)) {
  files[`reject-${slug(name)}.ts`] = `${HEADER}\n${statement}\n`;
}
for (const [name, statements] of Object.entries(ACCEPTED)) {
  files[`accept-${slug(name)}.ts`] = `${HEADER}\n${statements}\n`;
}

const project = new ContractProject(files, { jsx: ts.JsxEmit.Preserve });

beforeAll(() => {
  contracts.setContractConfig({ mode: "full", proveAtCompileTime: true });
});
afterAll(() => {
  contracts.setContractConfig({ mode: "full", proveAtCompileTime: false });
  project.dispose();
});

describe("a value that nothing checked", () => {
  it.each(Object.entries(REJECTED))("%s", (name, [, message]) => {
    const { errors } = project.transform(`reject-${slug(name)}.ts`);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(message);
  });

  it("is found in a file that names no refined type", () => {
    const { errors } = project.transform("far.ts");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(ANY);
  });

  it("is found in what JSX spreads, unless an attribute after it gives the value", () => {
    const { errors } = project.transform("jsx-any.tsx");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(ANY);
    expect(project.transform("jsx-checked.tsx").errors).toEqual([]);
  });

  it("is named, with the ways to do it instead", () => {
    const { errors } = project.transform("reject-a-cast-to-an-object.ts");
    expect(errors[0]).toContain("Config (which holds Positive)");
    expect(errors[0]).toContain(".refine()");
    expect(errors[0]).toContain("unsafeRefine<T>(value)");
  });
});

describe("no error for", () => {
  it.each(Object.keys(ACCEPTED))("%s", (name) => {
    const { errors, warnings } = project.transform(`accept-${slug(name)}.ts`);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("a file that opts out", () => {
    expect(project.transform("opted-out.ts").errors).toEqual([]);
  });
});

describe("the programs with no error", () => {
  it("type-check: they are code that someone can write", () => {
    const { program } = project;
    const wrong = Object.keys(files)
      .filter(
        (file) => file.startsWith("accept-") || file.startsWith("jsx-") || file === "erased.ts"
      )
      .flatMap((file) => program.getSourceFiles().filter((f) => f.fileName.endsWith(`/${file}`)))
      .flatMap((file) => program.getSemanticDiagnostics(file))
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
    expect(wrong).toEqual([]);
  });
});

it("is found where another file gives a module the refined type", () => {
  const legacy = `declare module "legacy" {
  export interface Row { name: string }
  export function put(r: Row): void;
}
`;
  const adds = `import type { Positive } from "@typesugar/type-system";
declare module "legacy" { interface Row { port: Positive } }
export {};
`;
  const use = `import { put } from "legacy"; put({ name: "b", port: JSON.parse("1") });`;
  const errorsIn = (texts: Record<string, string>) => {
    const project = new ContractProject({ "app/adds.ts": adds, ...texts });
    const files = Object.keys(texts).filter((f) => f.startsWith("app/use"));
    const errors = files.map((file) => project.transform(file).errors);
    project.dispose();
    return errors;
  };
  const found = [expect.stringMatching(ANY)];
  const routes = {
    "app/shims.d.ts": legacy,
    "app/more.d.ts": `declare module "more" { export * from "legacy"; }`,
    "app/again.ts": `export * from "legacy";`,
    "app/use.ts": use,
    "app/use-more.ts": use.replace("legacy", "more"),
    "app/use-again.ts": use.replace("legacy", "./again.js"),
    "app/use-type.ts": `export const r: import("legacy").Row = { name: "a", port: JSON.parse("1") };`,
  };
  expect(errorsIn(routes)).toEqual([found, found, found, found]);
  expect(errorsIn({ "app/shims.ts": legacy, "app/use.ts": use })).toEqual([found]);
  // The declared module counts, not the package of that name.
  const manifest = `{ "name": "legacy", "version": "1.0.0", "types": "index.d.ts" }`;
  const installed = {
    "app/node_modules/legacy/package.json": manifest,
    "app/node_modules/legacy/index.d.ts": "export {};",
  };
  expect(errorsIn({ ...installed, "app/shims.d.ts": legacy, "app/use.ts": use })).toEqual([found]);
});

it("is found through a package that is installed twice, of which TypeScript reads one copy", () => {
  const manifest = (name: string) =>
    `{ "name": "${name}", "version": "1.0.0", "types": "index.d.ts" }`;
  const a = {
    "package.json": manifest("a"),
    "index.d.ts": `export * from "./impl.js";`,
    "impl.d.ts": `import type { Positive } from "@typesugar/type-system";
export declare function take(x: Positive): void;
`,
  };
  const texts: Record<string, string> = {
    "app/node_modules/b/package.json": manifest("b"),
    "app/node_modules/b/index.d.ts": `export * from "a";`,
    "app/one.ts": `import { take } from "a"; take(JSON.parse("1"));`,
    "app/two.ts": `import { take } from "b"; take(JSON.parse("1"));`,
  };
  for (const [name, text] of Object.entries(a)) {
    texts[`app/node_modules/a/${name}`] = text;
    texts[`app/node_modules/b/node_modules/a/${name}`] = text;
  }
  const twice = new ContractProject(texts);
  const errors = ["app/one.ts", "app/two.ts"].map((file) => twice.transform(file).errors);
  twice.dispose();
  expect(errors).toEqual([[expect.stringMatching(ANY)], [expect.stringMatching(ANY)]]);
});

it("is found in JavaScript, where parentheses hold a cast", () => {
  const literals = ["-1", "1", '"a"', "`a${1}`", "true", "null", "typeof 1", "() => 1"];
  const lines = [
    `import { half, halves, halfOf } from "./half.js";`,
    ...literals.map((l) => `half(/** @type {any} */ (${l}));`),
    `half(((/** @type {any} */ (-1))));`,
    `halves(/** @type {any} */ ([-1]));`,
    `halfOf(/** @type {any} */ ({ n: -1 }));`,
    `halfOf({ n: /** @type {any} */ (-1) });`,
    `/** @returns {import("@typesugar/type-system").Positive} */`,
    `export const f = () => /** @type {any} */ (-1);`,
    `halfOf(/** @type {any} */ ({ ...JSON.parse("{}"), n: -1 }));`,
  ];
  // No cast: what is written after a spread is checked.
  const isFine = [
    `import { halfOf, positive } from "./half.js";`,
    `const rows = JSON.parse("[]");`,
    `halfOf(({ ...rows[0], n: positive }));`,
    `rows.map((/** @type {any} */ r) => halfOf(({ ...r, n: positive })));`,
    `/** @type {() => { n: import("@typesugar/type-system").Positive }} */`,
    `export const g = () => ({ ...rows[0], n: positive });`,
  ];
  const js = new ContractProject(
    {
      "half.ts": `import type { Positive } from "@typesugar/type-system";
export const half = (n: Positive): number => n / 2;
export const halves = (ns: Positive[]): number[] => ns.map(half);
export const halfOf = (at: { n: Positive }): number => half(at.n);
export declare const positive: Positive;
`,
      "main.ts": `export * from "./use.js";\nexport * from "./fine.js";`,
      "use.js": lines.join("\n"),
      "fine.js": isFine.join("\n"),
    },
    { allowJs: true }
  );
  const { errors } = js.transform("use.js");
  const fine = js.transform("fine.js");
  js.dispose();
  expect(errors).toEqual(Array(literals.length + 6).fill(expect.stringMatching(ANY)));
  expect(fine.errors).toEqual([]);
});

it("lists `Vec.from` without a check in the report, whatever it is called by", () => {
  const code = `import { Vec } from "@typesugar/type-system";
const of3 = Vec.from<number, 3>;
type From = typeof Vec.from;
interface Make extends From {}
declare const make: Make;
export const v = [of3([1]), make<number, 3>([1])];
`;
  const one = new ContractProject({ "a.ts": code });
  one.transform("a.ts");
  const { uncheckedRoutes } = contractsReportFor(one.program);
  one.dispose();
  expect(uncheckedRoutes.map((r) => r.route)).toEqual(["Vec.from", "Vec.from"]);
});

describe("unsafeRefine", () => {
  it("compiles to its argument where the type is written, and is an identity function", () => {
    const { code, errors } = project.transform("erased.ts");
    expect(errors).toEqual([]);
    expect(code).toMatch(/port = \(?80\)?;/);
    const m = project.load("erased.ts");
    expect(m.port).toBe(80);
    expect(m.kept).toBe(-1);
  });
});
