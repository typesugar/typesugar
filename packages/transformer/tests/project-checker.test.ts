/**
 * Macros on the project's own TypeScript 7.1 checker (PEP-072), the option
 * `checker: "project"`: the same output as with TypeScript 6's, and an error, never a
 * guess, where it has no answer.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import childProcess, { spawn } from "node:child_process";
import * as fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import * as ts from "typescript";
import { config, isTypeNodeNameableAt } from "@typesugar/core";
import { expandProgramSources } from "../src/declarations.js";
import {
  createPipeline,
  macroTransformerFactory,
  type TransformationPipeline,
} from "../src/pipeline.js";
import { type Api, startApi, stopApis } from "../src/project-checker/api.js";
import { createChecker } from "../src/project-checker/checker.js";
import { Failures } from "../src/project-checker/failure.js";
import {
  projectProgramMaker,
  useProjectChecker,
  withLazyFiles,
} from "../src/project-checker/index.js";
import { isParsed } from "../src/project-checker/lazy-file.js";
import { type Opened, openProgram } from "../src/project-checker/open.js";
import { createProjectHost, inProject, runnableTypeScript } from "../src/project-typescript.js";
import { readTsConfig } from "../src/tsconfig-utils.js";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(pkgRoot, "../..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");
const typescript7 = fs.realpathSync(path.join(pkgRoot, "node_modules/typescript-7"));
const typescript6 = fs.realpathSync(path.join(repoRoot, "node_modules/typescript"));

const dirs: string[] = [];
afterAll(() => {
  stopApis();
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

const OPTIONS = {
  target: "ES2022",
  module: "ESNext",
  moduleResolution: "Bundler",
  strict: true,
  skipLibCheck: true,
  experimentalDecorators: true,
  types: [],
  rootDir: "src",
  outDir: "out",
};

/** A project with these files under `src`, this repo's packages, and a TypeScript of its own. */
function makeProject(
  files: Record<string, string>,
  options: Record<string, unknown> = {},
  typescript = typescript7
): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-checker-")));
  dirs.push(dir);
  const link = (target: string, name: string) => {
    const at = path.join(dir, "node_modules", name);
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.symlinkSync(target, at, "dir");
  };
  for (const folder of fs.readdirSync(path.join(repoRoot, "packages"))) {
    const manifest = path.join(repoRoot, "packages", folder, "package.json");
    if (!fs.existsSync(manifest)) continue;
    link(path.dirname(manifest), JSON.parse(fs.readFileSync(manifest, "utf-8")).name);
  }
  link(path.join(repoRoot, "node_modules/effect"), "effect");
  link(typescript, "typescript");
  const write = (name: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  };
  for (const [name, text] of Object.entries(files)) write(`src/${name}`, text);
  write("package.json", `{"type":"module","typesugar":{"requiredGuard":"off"}}`);
  write(
    "tsconfig.json",
    JSON.stringify({ compilerOptions: { ...OPTIONS, ...options }, include: ["src"] })
  );
  return dir;
}

/**
 * The source files of a folder of the repo, whose macros give the same result each time.
 * It doesn't look inside `node_modules`: `readdirSync` follows the links there from package to
 * package, for a minute or more, and the test runner takes the silence for a failure.
 */
function filesOf(folder: string, under = ""): Record<string, string> {
  const found: Record<string, string> = {};
  for (const entry of fs.readdirSync(path.join(repoRoot, folder), { withFileTypes: true })) {
    const name = path.posix.join(under, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      Object.assign(found, filesOf(path.join(folder, entry.name), name));
    } else if (/\.[jt]sx?$/.test(entry.name)) {
      found[name] = fs
        .readFileSync(path.join(repoRoot, folder, entry.name), "utf-8")
        .replaceAll("new Date()", "new Date(0)")
        .replaceAll("Math.random()", "0.5");
    }
  }
  return found;
}

/** A project in JavaScript, whose types are in its comments. */
const javaScript = () => filesOf("packages/transformer/tests/fixtures/javascript");
const JAVASCRIPT = { allowJs: true, checkJs: true };

interface Run {
  code: number | null;
  stdout: string;
  /** What it wrote to stdout, then to stderr. */
  output: string;
}

function runCli(dir: string, args: string[], env: Record<string, string> = {}): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliPath, ...args], {
      cwd: dir,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    // One after the other: what comes first from two pipes is up to the system.
    let [stdout, stderr] = ["", ""];
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, output: stdout + stderr }));
  });
}

const FAILED = "type checker couldn't answer a macro";

describe("the same output with either checker", { timeout: 180_000 }, () => {
  /** What `build` writes and says: the expanded text, JavaScript, declarations and maps. */
  async function built(dir: string, checker: string): Promise<Record<string, string>> {
    const out = path.join(dir, checker);
    const project = path.join(dir, `tsconfig.${checker}.json`);
    const compilerOptions = { outDir: checker, sourceMap: true, declaration: true };
    fs.writeFileSync(project, JSON.stringify({ extends: "./tsconfig.json", compilerOptions }));
    const args = ["build", "-p", project, "--emit-expanded", path.join(out, "expanded")];
    const { code, output } = await runCli(dir, args, { TYPESUGAR_CHECKER: checker });
    const result: Record<string, string> = { output: `${output}exit ${code}` };
    for (const file of fs.readdirSync(out, { recursive: true, encoding: "utf-8" })) {
      const at = path.join(out, file);
      if (fs.statSync(at).isFile()) result[file] = fs.readFileSync(at, "utf-8");
    }
    return result;
  }

  const examples = fs
    .readdirSync(path.join(repoRoot, "examples/dry-runs"), { withFileTypes: true })
    .flatMap((entry) => (entry.isDirectory() ? [entry.name] : []));
  const SPREADS = `import "@typesugar/contracts/syntax";
import { contract } from "@typesugar/contracts";
interface Odd { check(): boolean }
@contract
export function array(x: string[]): string[] { ensures: { [...result].every((s) => s.trim() === s); } return x; }
@contract
export function fixed(x: readonly string[]): readonly string[] { ensures: { [...result].every((s) => s.trim() === s); } return x; }
@contract
export function tuple(x: [string, number]): [string, number] { ensures: { [...result].every((s) => s.toString() !== ""); } return x; }
@contract
export function text(x: string): string { ensures: { [...result].every((s) => s.trim() === s); } return x; }
@contract
export function impure(x: Odd[]): Odd[] { ensures: { [...result].every((s) => s.check()); } return x; }
`;

  /** Mapped types whose keys are known, and not. */
  const KEYS = `import { is } from "@typesugar/validate";
type Named<T> = { [K in "a" as \`x\${K}\`]: T };
type Getters<T> = { [K in keyof T as K extends \`_\${infer R}\` ? R : Exclude<K, "gone">]: T[K] };
export const named = is<Named<string>>();
export const getters = is<Getters<{ _a: string; b: number; gone: 1 }>>();
export const part = is<Partial<{ a: string }>>();
export function unknown<T, S extends string>(x: unknown) {
  type Prefixed = { [K in "a" | "b" as \`\${K}\${S}\`]: string };
  type Filtered = { [K in "a" | "b" as K extends S ? K : never]: string };
  return [is<Prefixed>()(x), is<Filtered>()(x), is<Partial<T>>()(x)];
}
type Nest<S extends string> = { [K in "a" | "b" as keyof { [P in K as \`\${P}_\${S}\`]: 1 }]: string };
type Fn<S> = { [K in "a" | "b" as (() => S) extends () => string ? K : never]: string };
type Shape<S> = { [P in "a"]: S };
type ByShape<S> = { [K in "a" | "b" as Shape<S> extends { a: string } ? K : never]: string };
type Bound<S extends string> = { [K in "a" | "b" as (<T extends S>(x: T) => void) extends (x: "q") => void ? K : never]: string };
type Inferred<S> = { [K in "a" | "b" as [K] extends [infer X extends S] ? X & string : never]: string };
type This<S> = { [K in "a" | "b" as ((this: S) => void) extends (this: string) => void ? K : never]: string };
export const bound = <S extends string>(x: unknown) => is<Bound<S>>()(x);
export const inferred = <S extends string>(x: unknown) => is<Inferred<S>>()(x);
export const thisOf = <S extends string>(x: unknown) => is<This<S>>()(x);
export const nested = <S extends string>(x: unknown) => is<Nest<S>>()(x);
export const returned = <S,>(x: unknown) => is<Fn<S>>()(x);
export const shaped = <S,>(x: unknown) => is<ByShape<S>>()(x);
export class Table<T> {
  made!: T;
  check(x: unknown) {
    type Own = { [K in "a" | "b" as { c: typeof Table; s: T } extends { s: string } ? K : never]: string };
    return is<Own>()(x);
  }
}
`;

  /** Declarations typesugar writes, of types that TypeScript 7 prints as they are written. */
  const PRINTED = `import "typesugar/required";
import { implicit, type Show } from "typesugar";
import { load, type User, type Maybe } from "./printed-lib";
/** @impl Show<User> */
export const showUser: Show<User> = { show: (u) => u.name };
export function shown<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
export function service(u: User) {
  const title = shown(u);
  return { title, last: (): Awaited<ReturnType<typeof load>> | "none" => "none" };
}
export const cached = { title: shown({ id: 1, name: "b" } as User), find: (id: number): Maybe<User> | "gone" => null };
`;
  const PRINTED_LIB = `export interface User { id: number; name: string }
export type Maybe<T> = T | null | undefined;
export async function load(id: number): Promise<User> { return { id, name: "a" }; }
`;
  /** An export that has another name in its own file, and exported types a copy goes through. */
  const DEFAULT = `import "typesugar/required";
import { derived, type Clone } from "typesugar";
/** @extension */
export default function doubled(n: number): number { return n * 2; }
export const x = (4).doubled();
export interface Leaf { v: number; kids: Leaf[]; at?: Date }
export interface Tree { l: Leaf; m: Map<string, Leaf>; r?: Tree }
export const cloneTree = derived<Clone<Tree>>();
`;

  it("can run a macro that reads the syntax before anything asks the checker", async () => {
    const dir = makeProject({ "printed.ts": PRINTED, "printed-lib.ts": PRINTED_LIB });
    const { code, output } = await runCli(dir, ["check", "--strict"], {
      TYPESUGAR_CHECKER: "project",
    });
    expect(`${output}exit ${code}`).toBe("exit 0");
  });

  /** Fields that TypeScript 7 has in another order. */
  const FIELDS = `import "typesugar/required";
import { derived, type Hash, type Ord } from "typesugar";
import { fieldNames } from "@typesugar/macros";
interface HasName { surname: string; given: string }
interface HasAge { years: number; id: number; months: number }
interface Person extends HasName, HasAge { own: number }
interface Flagged<T extends string> extends Record<T, boolean> { kind: number }
interface Generic<T> { v: T; id: number; b: T; a: T }
interface Sub<T> extends Omit<Generic<T>, "id"> { own: T }
class Point { z = 1; hidden = 2; constructor(public y: number, public x: number) {} w = 3 }
type Prettify<T> = { [K in keyof T]: T[K] } & {};
type Lists<T> = { [K in keyof T]: Array<T[K]> };
type Axis = "y" | "x";
enum Color { Red = "r", Green = "g", Blue = "b" }
type ByMonths = Pick<HasAge, "months"> & HasAge;
type Zeroed<T, K extends keyof T> = { [P in K]: number };
type Through<T, U> = (Zeroed<T, keyof T>);
type Keys<T> = keyof T;
type Via<T> = { [K in Keys<T>]: number };
type Hidden = Zeroed<ByMonths, "id" | "months" | "years">;
type Deep = Through<ByMonths, 1>;
type Concrete = { [K in keyof (HasName & ByMonths)]: number };
const defaults = { retries: 1, label: "a" };
const config = { ...defaults, priority: 1, ...{ late: 1, label: "b" }, last: 1 };
const { priority, ...others } = config;
const made = (c: boolean) => ({ id: 1, ...(c ? { score: 1 } : {}), rank: 1 });
type Made = Required<ReturnType<typeof made>>;
function near<T>(value: T) {
  type Row = Pick<Person, "months"> & HasName;
  return { value, row: null! as { [K in keyof Row]: number } };
}
type Near = ReturnType<typeof near<string>>["row"];
export const madeOrder = derived<Ord<Made>>();
export const sources = [
  fieldNames<Hidden>(), fieldNames<Deep>(), fieldNames<Via<ByMonths>>(), fieldNames<Concrete>(),
  fieldNames<Zeroed<ByMonths, "id" | "months">>(), fieldNames<typeof config>(), fieldNames<typeof others>(), fieldNames<Made>(), fieldNames<Near>(),
];
export const configured = derived<Ord<typeof config>>();
export const names = [
  fieldNames<Partial<HasName & HasAge>>(), fieldNames<Prettify<HasAge & HasName>>(),
  fieldNames<Readonly<Person>>(), fieldNames<Omit<Person, "id">>(), fieldNames<Lists<Person>>(),
  fieldNames<Omit<Person, "id"> & Pick<Person, "months" | "given">>(),
  fieldNames<{ [K in keyof Person]: boolean }>(), fieldNames<{ [K in keyof HasAge as \`get_\${K}\`]: 1 }>(),
  fieldNames<Omit<Sub<string>, "own">>(), fieldNames<Omit<Point, "hidden">>(),
  fieldNames<Record<Axis, 1>>(), fieldNames<Partial<Record<Axis, 1>>>(),
  fieldNames<Record<Color, 1>>(), fieldNames<Flagged<Axis>>(),
  fieldNames<Omit<{ kind: 1; q: 1; p: 1 } | { kind: 2; q: 2; p: 2 }, "kind">>(),
];
export const hash = derived<Hash<{ [K in keyof HasAge as K extends "id" ? "key" : K]: HasAge[K] }>>();
export const ord = derived<Ord<Record<Color, number>>>();
export const order = derived<Ord<Prettify<Omit<Person, "id"> & { top: string }>>>();
`;

  /** `F<A>` is rewritten here too, which moves what comes after it. */
  const KINDS = `export interface Functor<F> { map<A, B>(fa: F<A>, f: (a: A) => B): F<B> }
export interface Later { x: number; y: string }
`;

  /** Unions whose members TypeScript 7 has in another order, and types without end. */
  const UNIONS = `import "typesugar/required";
import { derived, type Clone, type Ord, type TypeGuard } from "typesugar";
interface Leaf<T> { k: "leaf"; v: T }
interface Branch<C> { k: "branch"; kids: C[] }
type Tree<T> = Leaf<T> | Branch<Tree<T>>;
export const clone = derived<Clone<Tree<number>>>();
/** @derive(Clone, Ord) */ export interface Doc { root: Leaf<string> | { k: "empty" } }
interface Box<K extends string, T> { kind: K; v: T }
type Grow<T> = Box<"a", Grow<T[]>[]> | Box<"b", T>;
export const guard = derived<TypeGuard<Grow<number>>>();
`;
  /** The fix for \`Eq\` looks at 5,000 types here: too many to nest a call for each. */
  const GROWS = `import "typesugar/required";
import type { Eq } from "typesugar";
type More<X> = X extends string ? 0 : { v?: More<X[]>; w?: More<[X]> };
type T = More<1>;
interface A { t: T }
/** @impl Eq<A> */
export const eqA: Eq<A> = { equals: () => true, notEquals: () => false };
type Other<X> = X extends string ? 0 : { v?: Other<X[]>; w?: Other<[X]> };
type U = Other<1>;
interface B { t: U }
/** @derive(Eq) */ interface Doc { b: B }
`;

  /** Errors inside what macros move, inline or leave out. */
  const ERRORS = `import "typesugar/required";
import "@typesugar/std/syntax/do";
import { cfg, comptime, pipe, staticAssert } from "typesugar";
import { match } from "@typesugar/std";
const inc = (n: number) => n + 1;
const size = (s: string) => s.length;
export const wrongStep = pipe(1, inc, size);
export const wrongName = pipe(1, inc, (n) => n.missing);
export const right = pipe("a", size, inc);
export const discarded = cfg("no.such.flag", (1 as number).nothing, 2);
export const chosen: string = cfg("no.such.flag", "a", 2);
export const inBlock = seq: { a << [1, 2]; b = a.nope } yield: { a + b };
export const arm = match(1 as number).when((n) => n.gone, () => 1).else(() => "x");
export const run: string = comptime(() => 1 + 1);
staticAssert(1 + 1 === 2, 5);
`;

  /** Functions that are called by another name, and those that copy or freeze a refined value. */
  const ROUTES = `import "typesugar/required";
import { freeze, type Frozen, type Positive, type Refined, Vec } from "@typesugar/type-system";
type Bounds = { lo: number; hi: number };
/** @refinement $.lo <= $.hi */
type Interval = Frozen<Refined<Bounds, "Interval">>;
declare const i: Interval;
declare const any: any;
declare const pos: Positive;
declare function take(x: Positive): void;
const clone = structuredClone<Interval>;
export const c = clone(i);
type CloneFn = typeof structuredClone;
interface Cloner extends CloneFn {}
declare const cloner: Cloner;
export const d = cloner(i);
const frost = freeze<number[]>;
export const e: Frozen<number[]> = frost(any);
(take.call)(null, any);
class Rows extends Array<any> {}
export const rows: Positive[] = new Rows(3);
const Arr = Array<any>;
export const arr: Positive[] = new Arr(3);
export const v = Vec.from<number, 3>([1, 2, 3]);
`;

  /** The types of links after a `?.`, and what may be missing. */
  const CHAINS = `import "typesugar";
import type { Option } from "@typesugar/fp";
interface User { readonly name: string; boss?: User }
/** @extension */
function label(self: User, mark = "!"): string { return self.name + mark; }
/** @extension */
function firstOf<T>(self: readonly T[]): T | undefined { return self[0]; }
export const found = (us: Map<string, User>) => us.get("a")?.label("?").trim();
export const deep = (u?: User) => u?.boss?.label().length ?? 0;
export const kept = (o?: { m: User | null; n: User }) => [o?.m?.label(), o?.n.label()];
export const first = (us?: User[]) => us?.firstOf()?.boss?.label();
export const none = (o?: Option<User>) => o?.map((u) => u.name).getOrElse(() => "none");
export const narrowed = (u?: User) => (u?.label() === "Ann!" ? u.name : "");
`;

  /** Which instance is used, and what is said of it (PEP-073): generic ones, and those for several types. */
  const INSTANCES = `import "typesugar/required";
import { derive, implicit, summon } from "typesugar";
import type { Clone, Eq, Json } from "@typesugar/std";
import type { Codec, Money, Rates } from "./money.js";
export enum Color { Red, Blue }
type Either<E, A> = { left: E } | { right: A };
type Outcome = Either<string, Set<Money>>;
interface Box<T> { value: T }
/** @impl */ export function eqEither<E, A>(e: Eq<E>, a: Eq<A>): Eq<Either<E, A>> {
  return {
    equals: (x, y) => ("left" in x ? "left" in y && e.equals(x.left, y.left) : "right" in y && a.equals(x.right, y.right)),
    notEquals: (x, y) => !eqEither(e, a).equals(x, y),
  };
}
/** @impl */ export function eqBox<T extends string>(): Eq<Box<T>> { return { equals: () => true, notEquals: () => false }; }
/** @impl */ export const caseless: Eq<string> = { equals: (a, b) => a.toLowerCase() === b.toLowerCase(), notEquals: (a, b) => a !== b };
/** @impl */ export const cloneFn: Clone<(() => void) | null> = { clone: (f) => f };
/** @impl */ export const text: Codec<Money, string> = { to: (m) => String(m.cents) };
const same = <A,>(a: A, b: A, E: Eq<A> = implicit()): boolean => E.equals(a, b);
const encoded = <A, B>(a: A, other: B, C: Codec<A, B> = implicit()): B => C.to(a) ?? other;
/** @derive(Eq, Clone, Json) */
export interface Cart { items: Map<string, Set<Money>>; color?: Color; tags: string[]; note: string | null; rates: Rates }
/** @derive(Clone) */ export interface Hook { n: number; run?: (() => void) | null }
/** @derive(Clone) */ export interface Event { at: Date; bytes: Uint8Array; span: [Date, Set<number>] }
/** @impl */ export function eqLabelled<A, B>(a: Eq<A>, b: Eq<B>): Eq<[label: A, of: B, n: number]> {
  return { equals: (x, y) => a.equals(x[0], y[0]) && b.equals(x[1], y[1]), notEquals: () => false };
}
export const pair = summon<Eq<[Set<string>, number]>>();
export const row = summon<Eq<readonly [string, Money[]]>>();
export const labelled = summon<Eq<[string, Money, number]>>();
export const outcome = summon<Eq<Outcome>>();
export const deep = summon<Eq<ReadonlyMap<Color, readonly Money[]>>>();
export const box = summon<Eq<Box<"a" | "b">>>();
export const carts = (a: Set<Cart>, b: Set<Cart>) => same(a, b) && same(a.size, b.size);
export function none(m: Money): null { return encoded(m, null); }
export const written = summon<Codec<Money, void>>();
export function local<A>(a: A, E: Eq<A> = implicit()) { return same(a, a) && E.equals(a, a); }
`;
  const MONEY = `import "typesugar/required";
import type { Eq } from "@typesugar/std";
/** @derive(Eq, Clone, Json) */ export interface Money { cents: number }
export type Rates = Record<string, number>;
/** @typeclass */ export interface Codec<A, B> { to(a: A): B }
`;

  /** What a type's tag names can be `null`: without `strictNullChecks`, that has to be asked with it. */
  const HELD = `import "typesugar";
type Nullable<A> = A | null;
/** @opaque Nullable<A> */
export interface Held<A> { get(other: A): A }
export function get<A>(h: Held<A>, other: A): A { const v: any = h; return v === null ? other : v; }
`;
  const USES_HELD = `import "typesugar/required";
import type { Held } from "./held.js";
export const either = (h: Held<{ n: number }> | undefined) => h?.get({ n: 9 }).n;
export const both = (h: Held<{ n: number }> | null) => h?.get({ n: 9 }).n;
`;

  /** Calls that are written as calls of functions, by the types that a checker has for them. */
  const IMPLICITS = `import "typesugar/required";
import { type Eq, implicit } from "typesugar";
/** @derive(Eq) */ export interface Place { x: number; near?: Place }
/** @extension */
function same<A>(self: A, other: A, E: Eq<A> = implicit()): boolean { return E.equals(self, other); }
/** @extension */
function kept<A>(self: A, E: Eq<A> = implicit()): A { E.equals(self, self); return self; }
/** @extension */
function uniq<A>(self: readonly A[], E: Eq<A> = implicit()): A[] {
  return self.filter((x, i) => self.findIndex((y) => E.equals(x, y)) === i);
}
export const sames = (p: Place, q: Place) => [p.same(q), p.kept().same(q), (1).same(2), "a".same("b")];
export const each = (ps: Place[]) => ps.uniq().map((p) => [p].uniq().map((q) => q.kept()));
export const maybe = (p?: Place) => [p?.same({ x: 1 }), p?.near?.same({ x: 1 }), p?.near?.kept().same(p)];
export const later = async (p?: { at: Place }, q?: Promise<Place>) => p?.at.same((await q)!);
export const own = <A,>(a: A, b: A, E: Eq<A> = implicit()) => a.same(b);
`;

  it.concurrent.each<[string, () => Record<string, string>, number, object?]>([
    [
      "the check corpus",
      () => filesOf("packages/transformer/tests/fixtures/check-corpus/cases"),
      30,
    ],
    ["the documentation examples", () => filesOf("docs/examples"), 30],
    [
      "the examples, and types that the two checkers describe differently",
      () => ({
        ...Object.assign({}, ...examples.map((e) => filesOf(`examples/dry-runs/${e}`, e))),
        ...filesOf("examples/basic/src", "basic"),
        ...filesOf("examples/implicits", "implicits"),
        "spreads.ts": SPREADS,
        "keys.ts": KEYS,
        "unions.ts": UNIONS,
        "errors.ts": ERRORS,
        "chains.ts": CHAINS,
        "implicits.ts": IMPLICITS,
        "grows.ts": GROWS,
        "printed.ts": PRINTED,
        "printed-lib.ts": PRINTED_LIB,
        "default.ts": DEFAULT,
        "fields.ts": FIELDS,
        "instances.ts": INSTANCES,
        "money.ts": MONEY,
        "kinds.d.ts": KINDS,
        ...filesOf("packages/transformer/tests/fixtures/names", "names"),
        "routes.ts": ROUTES,
        "of-kinds.ts": `import { derived, type Eq } from "typesugar";
import type { Later } from "./kinds";
export const eqLater = derived<Eq<Later>>();
`,
      }),
      8,
    ],
    [
      "a project without strictNullChecks",
      () => ({ "chains.ts": CHAINS, "held.ts": HELD, "uses-held.ts": USES_HELD }),
      1,
      { strict: false },
    ],
    ["JavaScript, with its types in comments", javaScript, 3, JAVASCRIPT],
  ])("%s", async (_name, files, atLeast, options) => {
    const dir = makeProject(files(), options);
    const [six, seven] = await Promise.all([built(dir, "built-in"), built(dir, "project")]);
    expect(Object.keys(six).filter((f) => f.startsWith("expanded")).length).toBeGreaterThan(
      atLeast
    );
    expect(Object.keys(six).some((f) => f.endsWith(".js.map"))).toBe(true);
    expect(six.output).not.toContain("RangeError");
    if ("held.js" in six) expect(six["uses-held.js"]).toContain("h === undefined ?");
    // One file at a time: the difference is then readable.
    for (const file of new Set([...Object.keys(six), ...Object.keys(seven)])) {
      // TypeScript 6 prints a type's part as written, with its position: the `=` after the type
      // then leads into that annotation, and with 7's checker to the name before it.
      if (file.endsWith("printed.js.map")) continue;
      expect(seven[file], file).toBe(six[file]);
    }
  });
});

it("lets `fix` check its edits with the project's checker", { timeout: 180_000 }, async () => {
  const source = `import "typesugar/required";
import { type Eq } from "typesugar";
interface Point { x: number }
export const same = (a: Point, b: Point) => summon<Eq<Point>>().equals(a, b);
`;
  const fixed = async (checker: string) => {
    const dir = makeProject({ "main.ts": source });
    const { output } = await runCli(dir, ["fix"], { TYPESUGAR_CHECKER: checker });
    expect(output).not.toContain("TS9706");
    return fs.readFileSync(path.join(dir, "src/main.ts"), "utf-8");
  };
  const [six, seven] = await Promise.all([fixed("built-in"), fixed("project")]);
  expect(six).toContain("derived<Eq<Point>>()");
  expect(seven).toBe(six);
});

describe("the project's checker", { timeout: 60_000 }, () => {
  afterEach(() => {
    delete process.env.TYPESUGAR_CHECKER;
    config.reset();
    stopApis();
    vi.restoreAllMocks();
  });

  const DERIVES = `import { Eq } from "@typesugar/std";
import type { Id } from "./id";
/** @derive(Eq) */
export interface User { id: Id; name: string }
`;
  const FILES = { "main.ts": DERIVES, "id.ts": "export type Id = number;\n" };

  function pipelineOf(dir: string, options = {}): TransformationPipeline {
    process.env.TYPESUGAR_CHECKER = "project"; // As the pipeline loads the project's own configuration.
    const project = path.join(dir, "tsconfig.json");
    return createPipeline(project, { projectChecker: true, ...options });
  }

  /** A program with its checker in TypeScript 7.1, and what it couldn't answer. */
  function open(files: Record<string, string>, options = {}) {
    const dir = makeProject(files, options);
    const configFile = path.join(dir, "tsconfig.json");
    return inProject(configFile, () => {
      const parsed = readTsConfig(configFile);
      const host = createProjectHost(parsed.options);
      const program = ts.createProgram(parsed.fileNames, parsed.options, host);
      const typescript = runnableTypeScript(configFile);
      const api = typeof typescript === "string" ? typescript : startApi(typescript, dir);
      if (typeof api === "string") throw new Error(api);
      const opened = openProgram(program, configFile, api);
      if (typeof opened === "string") throw new Error(opened);
      const failures = new Failures(api);
      const checker = createChecker(program, api, opened.program7, failures);
      const file = program.getSourceFile(path.join(dir, "src/main.ts"))!;
      return { program, checker, failures, file };
    });
  }

  /** The programs of a project, each made from the last one after an edit, as `watch` makes them. */
  function edits(dir: string) {
    const configFile = path.join(dir, "tsconfig.json");
    const { options, fileNames } = readTsConfig(configFile);
    const api = inProject(configFile, () =>
      startApi(runnableTypeScript(configFile) as never, dir)
    ) as Api;
    let last: { program: ts.Program; as: Opened } | undefined;
    const next = (failures = new Failures(api)) =>
      inProject(configFile, () => {
        const host = createProjectHost(options);
        const { getSourceFile } = host;
        host.getSourceFile = (name, ...rest) => {
          const old = last?.program.getSourceFile(name);
          return old && old.text === host.readFile(name) ? old : getSourceFile(name, ...rest);
        };
        const before = last?.program;
        const program = ts.createProgram(fileNames, options, host, before);
        const as = openProgram(program, configFile, api, last?.as) as Opened;
        last = { program, as };
        const checker = createChecker(program, api, as.program7, failures, { before });
        const sourceFile = (name: string) => program.getSourceFile(path.join(dir, "src", name))!;
        return { program, host, checker, sourceFile };
      });
    return { api, options, fileNames, next };
  }

  it("asks again about what it was asked before an edit, in one message", () => {
    const uses = Array.from({ length: 40 }, (_, i) => `export const v${i} = Math.max(${i}, 1);`);
    const main = (added = "", first = uses[0]) => [first, ...uses.slice(1), added].join("\n");
    const dir = makeProject({ "main.ts": main(), "other.ts": "export const other = 1;\n" });
    const { api, next } = edits(dir);
    const failures = new Failures(api);
    const ask = vi.spyOn(failures, "ask");
    /** Asks about one place in each statement. */
    const askedAfter = (text: string): { types: string[]; messages: number } => {
      fs.writeFileSync(path.join(dir, "src/main.ts"), text);
      const { program, checker, sourceFile } = next(failures);
      ask.mockClear();
      const six = program.getTypeChecker();
      const statements = sourceFile("main.ts").statements.filter(ts.isVariableStatement);
      const types = statements.map((statement, i) => {
        const { name, initializer } = statement.declarationList.declarations[0];
        const node = i % 4 ? name : (initializer as ts.CallExpression).arguments[0];
        const type = checker.typeToString(checker.getTypeAtLocation(node));
        expect(type).toBe(six.typeToString(six.getTypeAtLocation(node)));
        return type;
      });
      const about = ask.mock.calls.filter(([what]) => /AtLocation|about a file/.test(what));
      return { types, messages: about.length };
    };
    const first = askedAfter(main());
    const more = "export const more = Math.min(1, 2);";
    const added = askedAfter(main(more));
    const changed = askedAfter(main(more, `export const text = String("a");`));
    expect(first.types).toHaveLength(40);
    expect(added.types).toHaveLength(41);
    expect(changed.types[0]).toBe('"a"');
    expect(added.messages).toBeLessThan(first.messages);
    expect(changed.messages).toBeLessThan(first.messages);
  });

  it("doesn't keep the programs from before an edit, nor their expanded ones", async () => {
    const text = (n: number) => `export const n = [${n}];\n`;
    // What is known of a file is kept until that file is edited.
    const unedited = ["other.ts", "script.js"];
    const others = Object.fromEntries(unedited.map((name) => [name, "export const one = 1;\n"]));
    const dir = makeProject({ "main.ts": text(0), ...others }, { allowJs: true });
    const configFile = path.join(dir, "tsconfig.json");
    const main = path.join(dir, "src/main.ts");
    const before: WeakRef<ts.Program>[] = [];
    const { options, fileNames, next } = edits(dir);
    const makeExpanded = projectProgramMaker(configFile)!;
    const edit = (n: number): void => {
      fs.writeFileSync(main, text(n));
      const { program, host, checker, sourceFile } = next();
      for (const name of ["main.ts", ...unedited]) {
        checker.getTypeAtLocation(sourceFile(name).statements[0]);
      }
      const { program: expanded } = inProject(configFile, () =>
        makeExpanded({
          ...{ program, options, host, rootNames: fileNames, reuse: undefined },
          expandedText: () => undefined,
          withoutDirectives: () => false,
          isWhole: () => true,
        })
      );
      expect(expanded.getSemanticDiagnostics()).toEqual([]);
      before.push(new WeakRef(program), new WeakRef(expanded));
    };
    for (let n = 1; n <= 5; n++) {
      edit(n);
      await new Promise((resolve) => setImmediate(resolve)); // what a WeakRef gave is kept until then
    }
    setFlagsFromString("--expose-gc");
    runInNewContext("gc")();
    // Those of the last two edits can still be needed.
    expect(before.slice(0, 6).filter((ref) => ref.deref())).toHaveLength(0);
    expect(before.at(-2)?.deref()?.getSourceFile(main)?.text).toBe(text(5));
  });

  it.each([
    ["in a declaration file, outside the program", "types.d.ts", `import("../lib/rep.js").Rep`, ""],
    [
      "over lines",
      "types.ts",
      `import(\n *   "../lib/rep.js"\n * ).Rep`,
      `import "../lib/rep.js";\n`,
    ],
    [
      "with a mode",
      "types.ts",
      `import("../lib/rep.js", { with: { "resolution-mode": "import" } }).Rep`,
      `import "../lib/rep.js";\n`,
    ],
    [
      "that a call names too",
      "types.ts",
      `import("../lib/rep.js").Rep`,
      `import "../lib/rep.js";\n`,
      `declare const require: (n: string) => unknown;\nexport const r = () => require("../lib/rep.js");\n`,
    ],
  ])("sees an edit of a module that a tag names %s", (_what, name, tag, also, before = "") => {
    const main = (n: number) =>
      `${also}import { type Money } from "./types.js";\nexport const n${n} = (m: Money) => m.value;\n`;
    const dir = makeProject({
      "main.ts": main(1),
      [name]: `${name === "types.ts" ? `import "typesugar";\n${before}` : ""}/**\n * @opaque ${tag}\n */\nexport interface Money { readonly value: number }\n`,
    });
    const [rep, mainFile] = [path.join(dir, "lib/rep.ts"), path.join(dir, "src/main.ts")];
    fs.mkdirSync(path.dirname(rep));
    fs.writeFileSync(rep, "export interface Rep { value: number; c: string }\n");
    const pipeline = pipelineOf(dir);
    expect(pipeline.transform(mainFile).code).toContain("m.value");
    fs.writeFileSync(rep, "export type Rep = number;\n");
    fs.writeFileSync(mainFile, main(2));
    for (const file of [rep, mainFile]) pipeline.invalidate(file);
    const { code } = pipeline.transform(mainFile);
    expect(code).toBe(pipelineOf(dir).transform(mainFile).code);
    expect(code).not.toContain("m.value");
  });

  it("sees an edit of a module that a tag's file only imports as another", () => {
    const main = (n: number) =>
      `import "./import.js";\nimport { type Money } from "./types.js";\nexport const n${n} = (m: Money) => m.value;\n`;
    const rep = "export interface Rep { value: number; c: string }\n";
    const dir = makeProject(
      {
        "main.ts": main(1),
        "types.ts": `import "typesugar";
import type { Rep as R } from "#rep" with { "resolution-mode": "require" };
export type Other = R;
/** @opaque import("#rep").Rep */
export interface Money { readonly value: number }
`,
        "import.ts": rep,
        "require.cts": rep,
      },
      { module: "nodenext", moduleResolution: "nodenext" }
    );
    const manifest = path.join(dir, "package.json");
    const imports = { "#rep": { import: "./src/import.ts", require: "./src/require.cts" } };
    fs.writeFileSync(
      manifest,
      JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, "utf-8")), imports })
    );
    const [mainFile, imported] = ["main.ts", "import.ts"].map((f) => path.join(dir, "src", f));
    const pipeline = pipelineOf(dir);
    expect(pipeline.transform(mainFile).code).toContain("m.value");
    fs.writeFileSync(imported, "export type Rep = number;\n");
    fs.writeFileSync(mainFile, main(2));
    for (const file of [imported, mainFile]) pipeline.invalidate(file);
    const { code } = pipeline.transform(mainFile);
    expect(code).toBe(pipelineOf(dir).transform(mainFile).code);
    expect(code).not.toContain("m.value");
  });

  it("finds the extension calls that an edit elsewhere makes, and no more those that it ends", () => {
    const kind = (type: string) => `export declare const kind: ${type};\n`;
    const dir = makeProject({
      "main.ts": `import { middle } from "./middle.js";
import { said } from "./extensions.js";
export const last = middle.said();
`,
      // An extension call of its own, whose type says what the call in main.ts is.
      "middle.ts": `import { kind } from "./kind.js";
import { copy } from "./extensions.js";
export const middle = kind.copy();
`,
      "alone.ts": `import { said } from "./extensions.js";
export const none = "a".toUpperCase(), one = (1).said();
`,
      "extensions.ts": `/** @extension */
export function copy<A extends { readonly id: number } | number>(self: A): A { return self; }
/** @extension */
export function said(self: number): string { return String(self); }
`,
      "kind.ts": kind("string"),
    });
    const [kindFile, ...others] = ["kind.ts", "main.ts", "middle.ts", "alone.ts"].map((f) =>
      path.join(dir, "src", f)
    );
    const pipeline = pipelineOf(dir);
    const codes = (by: ReturnType<typeof pipelineOf>) => others.map((f) => by.transform(f).code);
    expect(codes(pipeline)[0]).toContain("middle.said()");
    const calls = ["number", "{ readonly id: 1; said(): 2 }", "string", "number"].map((type) => {
      fs.writeFileSync(kindFile, kind(type));
      pipeline.invalidate(kindFile);
      const found = codes(pipeline);
      expect(found).toEqual(codes(pipelineOf(dir)));
      expect(found[2]).toContain("said((1))");
      return found.slice(0, 2).map((code) => /= (.*);/.exec(code)![1]);
    });
    expect(calls).toEqual([
      ["said(middle)", "copy(kind)"],
      ["middle.said()", "copy(kind)"],
      ["middle.said()", "kind.copy()"],
      ["said(middle)", "copy(kind)"],
    ]);
  });

  it("asks about the values of shorthand properties together", () => {
    const uses = Array.from({ length: 40 }, (_, i) => `export const v${i} = { text, id };`);
    const { program, checker, failures, file } = open({
      "main.ts": `
declare const text: string | undefined; declare const id: any;
${uses.join("\n")}
export const narrowed = text ? { text } : 0;
export const none = { missing };
`,
    });
    const ask = vi.spyOn(failures, "ask");
    const typesBy = (by: ts.TypeChecker): string[] => {
      const types: string[] = [];
      const visit = (node: ts.Node): void => {
        if (ts.isShorthandPropertyAssignment(node)) {
          const value = by.getShorthandAssignmentValueSymbol(node);
          const type = value && by.getTypeOfSymbolAtLocation(value, node.name);
          types.push(`${node.name.text}: ${type ? by.typeToString(type) : "nothing"}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(file);
      return types;
    };
    const types = typesBy(checker);
    const about = ask.mock.calls.filter(([what]) => /Shorthand|a file/.test(what));
    expect(types).toEqual(typesBy(program.getTypeChecker()));
    expect(types.slice(-3)).toEqual(["id: any", "text: string | undefined", "missing: nothing"]);
    expect(types).toHaveLength(82);
    expect(about.length).toBeLessThan(40);
  });

  it("sees what an edit makes global: a script's names, and those of a `declare global`", () => {
    const using = "export const shared: Shared = { id: 1 };\n";
    const versions = [
      { "a.ts": "export interface Shared { no: 1 }\n" },
      { "a.ts": "interface Shared { id: number }\n" }, // A script: its names are global.
      { "a.ts": "interface Shared { id: string }\n" },
      { "a.ts": "export {};\ndeclare global { interface Shared { id: boolean } }\n" },
    ];
    const dir = makeProject({ "main.ts": using, "a.ts": versions[0]["a.ts"] });
    const { next } = edits(dir);
    const seen = versions.map((version) => {
      fs.writeFileSync(path.join(dir, "src/a.ts"), version["a.ts"]);
      const { checker, sourceFile } = next();
      const [statement] = sourceFile("main.ts").statements;
      const [{ name }] = (statement as ts.VariableStatement).declarationList.declarations;
      const id = checker.getTypeAtLocation(name).getProperty("id");
      return id && checker.typeToString(checker.getTypeOfSymbol(id));
    });
    expect(seen).toEqual([undefined, "number", "string", "boolean"]);
  });

  it("describes types, symbols and signatures as TypeScript 6's does", () => {
    const { program, checker, file } = open({
      "main.ts": `
interface Eq<A> { equals(a: A, b: A): boolean }
export interface Ord<A> extends Eq<A> { compare?(a: A, ...rest: A[]): number; readonly tag: "ord" }
export class Box<T extends object = {}> implements Ord<T> {
  declare readonly tag: "ord"; #own = 1; static made = 0;
  constructor(readonly value: T) {} equals(a: T, b: T) { return a === b && this.#own > 0; }
}
export enum Color { Red, Green = 5 } export const enum Text { A = "a" }
export const tuple: readonly [a: string, b?: number, ...rest: boolean[]] = ["x"];
export type Keys<T> = { readonly [K in keyof T as \`get\${K & string}\`]?: T[K] };
export type Pick2<T> = T extends (infer U)[] ? U : never; export type At<T, K extends keyof T> = T[K];
export const values = [1n, -5n, "s", 3, true, null, undefined, Color.Green, Text.A, Symbol.iterator] as const;
export const keys: Keys<{ a: 1; b?: 2 }> = {}; export declare const at: At<Box, "value">;
export function isText(x: unknown): x is string { return typeof x === "string"; }
export abstract class Shape { abstract area(): number; get size() { return this.area(); } }
export const box = new Box({ n: 1 }); box.value.n.toFixed(Color.Green); isText(tuple[0]);
export const later = async <T,>(x: T) => ({ x, tuple, ...box }); [...tuple].map((v) => v);
`,
    });
    const six = program.getTypeChecker();
    const { NoTruncation } = ts.TypeFormatFlags;
    const printer = ts.createPrinter({ removeComments: true });
    const describeType = (c: ts.TypeChecker, type: ts.Type, node: ts.Node) => ({
      text: c.typeToString(type, node, NoTruncation),
      flags: type.flags,
      objectFlags: ((type as ts.ObjectType).objectFlags ?? 0) & 0x3f, // What kind of object.
      symbol: type.symbol?.name,
      alias: type.aliasSymbol?.name,
      value: type.isLiteral() ? type.value : undefined,
      // Of a union, both have only the first member's, and their orders differ.
      properties: type.flags & ts.TypeFlags.Object ? type.getProperties().length : 0,
      signatures: type.getCallSignatures().map((s) => c.signatureToString(s, node, NoTruncation)),
      constructors: type.getConstructSignatures().map((s) => c.signatureToString(s, node)),
      node: printer.printNode(
        ts.EmitHint.Unspecified,
        c.typeToTypeNode(type, node, ts.NodeBuilderFlags.NoTruncation)!,
        file
      ),
    });
    const describeSymbol = (symbol: ts.Symbol | undefined) =>
      symbol && {
        name: symbol.name,
        flags: symbol.flags & ~ts.SymbolFlags.Transient,
        declarations: symbol.declarations?.map((d) => d), // The same nodes, not alike ones.
      };
    let asked = 0;
    const visit = (node: ts.Node) => {
      if (ts.isExpression(node) || ts.isTypeNode(node)) {
        asked++;
        // As words in any order: 7 puts the members of a union in another one.
        const of = (c: ts.TypeChecker) => {
          const { text, node: written, ...rest } = describeType(c, c.getTypeAtLocation(node), node);
          return { ...rest, words: `${text} ${written}`.split(/\W+/).sort().join(" ") };
        };
        expect(of(checker), node.getText()).toEqual(of(six));
      }
      if (ts.isIdentifier(node)) {
        const mine = describeSymbol(checker.getSymbolAtLocation(node));
        const theirs = describeSymbol(six.getSymbolAtLocation(node));
        expect({ ...mine, declarations: 0 }, node.text).toEqual({ ...theirs, declarations: 0 });
        mine?.declarations?.forEach((d, i) => expect(d === theirs?.declarations?.[i]).toBe(true));
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    expect(asked).toBeGreaterThan(100);
  });

  it("finds what TypeScript 7 doesn't: under node16, an import without its extension", () => {
    const files = { ...FILES, "other.ts": `export type { Id } from "./id";\n` };
    const dir = makeProject(files, { module: "Node16", moduleResolution: "Node16" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const main = path.join(dir, "src/main.ts");
    const { code, diagnostics } = pipelineOf(dir).transform(main);
    expect(warn).not.toHaveBeenCalled();
    expect(diagnostics).toEqual([]);
    delete process.env.TYPESUGAR_CHECKER;
    const project = path.join(dir, "tsconfig.json");
    expect(code).toBe(createPipeline(project).transform(main).code);
    expect(code).toContain("a.id === b.id");
  });

  it("does the same for the imports and augmentations of a declaration file", () => {
    const files = {
      "base.d.ts": `import type { Deep } from "../lib/deep";
export interface Base extends Deep { id: number }
`,
      // Not among the root files, so TypeScript 7 loads neither until it is told of them.
      "../lib/deep.d.ts": `import type { Far } from "./far";
export interface Deep extends Far { deep: number }
`,
      "../lib/far.d.ts": `export interface Far { far: number }\n`,
      "more.d.ts": `import type { Base } from "./base";
declare module "./base" { interface Base { added: number } }
export interface Later extends Base { own: number }
`,
      // It loads base.d.ts, so no file is missing from TypeScript 7's program.
      "main.ts": `import "typesugar/required";
import { derived, type Eq } from "typesugar";
import type { Base } from "./base.js";
import type { Later } from "./more.js";
export const eqBase = derived<Eq<Base>>();
export const eqLater = derived<Eq<Later>>();
`,
    };
    const dir = makeProject(files, { module: "Node16", moduleResolution: "Node16" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const main = path.join(dir, "src/main.ts");
    const { code, diagnostics } = pipelineOf(dir).transform(main);
    expect(warn).not.toHaveBeenCalled();
    expect(diagnostics).toEqual([]);
    const inherited =
      "a.id === b.id && a.added === b.added && a.deep === b.deep && a.far === b.far";
    expect(code).toContain(`{ return ${inherited}; }`);
    expect(code).toContain(`{ return a.own === b.own && ${inherited}; }`);
  });

  /** A project whose tsconfig names the package `globals` in `types`, and derives for what that declares. */
  function withGlobals(versions: string, seven: string): string {
    const main = `import "typesugar/required";
import { derived, type Eq } from "typesugar";
type Row = Shared extends { extra: string } ? { id: number; seven: string } : { id: number };
export const eqRow = derived<Eq<Row>>();
`;
    const dir = makeProject({ "main.ts": main }, { types: ["globals"] });
    const files = {
      "package.json": `{ "name": "globals", "types": "index.d.ts"${versions} }`,
      "index.d.ts": `interface Shared { id: number }\n`,
      "seven/index.d.ts": seven,
    };
    const globals = path.join(dir, "node_modules/globals");
    fs.mkdirSync(path.join(globals, "seven"), { recursive: true });
    for (const [name, text] of Object.entries(files)) {
      fs.writeFileSync(path.join(globals, name), text);
    }
    return path.join(dir, "src/main.ts");
  }

  it("finds the packages of `types` from another folder", () => {
    const main = withGlobals("", "");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { code } = pipelineOf(path.resolve(main, "../..")).transform(main);
    expect(warn).not.toHaveBeenCalled();
    expect(code).toContain("{ return a.id === b.id; }");
  });

  const REFERENCE = `/// <reference types="other" />\n`;
  /** A project with a JSX runtime that declares `Shared` globally, as the project itself does. */
  function withRuntime(files: Record<string, string>): string {
    const main = `import "typesugar/required";
import { derived, type Eq } from "typesugar";
export const eqShared = derived<Eq<Shared>>();
`;
    const dir = makeProject({ "main.ts": main, ...files }, { jsx: "react-jsx" });
    const runtime = {
      "package.json": `{ "name": "react" }`,
      "global.d.ts": `interface Shared { runtime: number }\n`,
      "jsx-runtime.d.ts": `/// <reference path="./global.d.ts" />
export as namespace Runtime;
export namespace JSX { interface IntrinsicElements { p: {} } }
`,
    };
    const other = {
      "package.json": `{ "name": "other" }`,
      "index.d.ts": `interface Other { other: number }\n`,
    };
    for (const [name, files] of Object.entries({ react: runtime, other })) {
      const folder = path.join(dir, "node_modules", name);
      fs.mkdirSync(folder);
      for (const [file, text] of Object.entries(files)) {
        fs.writeFileSync(path.join(folder, file), text);
      }
    }
    return path.join(dir, "src/main.ts");
  }

  it.each([
    ["with a file that can hold JSX", { "view.tsx": `export const view = <p />;\n` }],
    ["without one", {}],
    ["after what the first module refers to", { "app.ts": `${REFERENCE}export const app = 1;\n` }],
    ["and in a file that can hold JSX", { "app.tsx": `${REFERENCE}export const app = <p />;\n` }],
  ])("loads the JSX runtime where TypeScript 6 does, %s", (_, views: Record<string, string>) => {
    const main = withRuntime({ "own.d.ts": `interface Shared { own: number }\n`, ...views });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { code } = pipelineOf(path.resolve(main, "../..")).transform(main);
    expect(warn).not.toHaveBeenCalled();
    expect(code).toContain("{ return a.runtime === b.runtime && a.own === b.own; }");
  });

  it("asks TypeScript 6 where TypeScript 7 merges global declarations in another order", () => {
    const main = withRuntime({
      // The first module isn't a root file.
      "first.d.ts": `/// <reference path="../lib/module.ts" />\ninterface Shared { own: number }\n`,
      "../lib/module.ts": `export const one = 1;\n`,
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { code } = pipelineOf(path.resolve(main, "../..")).transform(main);
    expect(code).toContain("{ return a.runtime === b.runtime && a.own === b.own; }");
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/can't be used: with TypeScript 7\S+, it loads .* in another order/)
    );
  });

  it("does so too where two modules give themselves the same global name", () => {
    const main = withRuntime({
      "first.d.ts": `import "../lib/module";\nexport as namespace Runtime;\nexport const own: 1;\n`,
      "../lib/module.ts": `export const one = 1;\n`,
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    pipelineOf(path.resolve(main, "../..")).transform(main);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/it loads .* in another order/));
  });

  it("asks TypeScript 6 where TypeScript 7 loads a file more", () => {
    const main = withGlobals(
      `, "typesVersions": { ">=7": { "*": ["seven/*"] } }`,
      `/// <reference path="../index.d.ts" />\ninterface Shared { extra: string }\n`
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { code } = pipelineOf(path.resolve(main, "../..")).transform(main);
    expect(code).toContain("{ return a.id === b.id; }");
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(
        /can't be used: with TypeScript 7\S+, it also loads .*seven\/index\.d\.ts/
      )
    );
  });

  it("reports an answer that was missing before a label's rewrite replaced the program", () => {
    const block = (name: string) => `import "typesugar/required";
import { seq } from "@typesugar/std/syntax/do";
export const ${name} = (xs: number[]) => seq: { x << xs } yield: { x };
`;
    const dir = makeProject({ "a.ts": block("a"), "b.ts": block("b") });
    const { ask } = Failures.prototype;
    let left = 0;
    // The scan of a file's labels catches it, and takes the label for one that isn't imported.
    vi.spyOn(Failures.prototype, "ask").mockImplementation(function (
      this: Failures,
      what,
      question
    ) {
      if (what.includes("getImmediateAliasedSymbol") && --left === 0) throw this.record(what);
      return ask.call(this, what, question);
    });
    const messagesFailingAt = (nth: number) => {
      left = nth;
      const { diagnostics } = pipelineOf(dir).transform(path.join(dir, "src/b.ts"));
      return diagnostics.map((d) => d.message);
    };
    expect(messagesFailingAt(0)).toEqual([]);
    for (const nth of [1, 2, 3]) {
      expect(messagesFailingAt(nth)).toEqual([expect.stringContaining(FAILED)]);
    }
  });

  it("parses no declaration file that can't have the instance or the code it looks for", () => {
    const dir = makeProject({
      "limits.d.ts": "export declare const least: number, most: bigint;\n",
      "shows.d.ts": `import type { Show } from "./show";
export declare const range: { from: number; to: number }, showDate: Show<Date>;\n`,
      "show.ts": `/** @typeclass */
export interface Show<A> { show(a: A): string }\n`,
      "main.ts": `import { implicit } from "typesugar";
import { least } from "./limits";
import type { Show } from "./show";
import { showDate } from "./shows";
type Later = Promise<number>;
/** @impl Show<Later> */
export const later: Show<Later> = { show: (a) => Object.keys(a).join() };
/** @impl Show<{ size: number }> */
export const sized: Show<{ size: number }> = { show: (a) => String(Math.round(a.size)) };
export const sizeOf = (item: Readonly<{ size: number }>): number => item.size;
function shown<A>(a: A, S: Show<A> = implicit()): string { return S.show(a); }
declare const soon: Later;
export const all = [shown(soon), shown({ size: least }), shown(new Date(0), showDate)];
`,
    });
    config.set({ checker: "project" });
    const configFile = path.join(dir, "tsconfig.json");
    const { options, fileNames } = readTsConfig(configFile);
    const { program, diagnostics, expanded } = inProject(configFile, () => {
      // As the command makes it.
      const host = withLazyFiles(createProjectHost(options), options);
      const program = ts.createProgram(fileNames, options, host);
      useProjectChecker(program);
      const diagnostics: string[] = [];
      const onDiagnostic = ({ message }: { message: string }) => diagnostics.push(message);
      const factory = macroTransformerFactory(program, { onDiagnostic });
      return { program, diagnostics, expanded: expandProgramSources(program, factory) };
    });
    expect(diagnostics).toEqual([]);
    // Both calls have their instance, and a copy of `shown` made for it.
    expect(expanded.get(path.join(dir, "src/main.ts"))!.text).toMatch(
      /\[__typesugar___shown_\w+\(soon\), __typesugar___shown_\w+\(\{ size: least \}\)/
    );
    const parsed = program.getSourceFiles().filter(isParsed);
    const names = parsed.map((f) => path.basename(f.fileName));
    expect(names).toContain("shows.d.ts"); // `showDate` may be an instance, without a tag.
    expect(names.filter((name) => /^(lib|limits)\./.test(name))).toEqual([]);
  });

  it("has `Ord` refuse a mapped type where it can't tell whose fields it has", () => {
    const dir = makeProject({
      "main.ts": `import "typesugar/required";
import { derived, type Ord } from "typesugar";
interface Person { id: number; name: string }
type Both<A, B> = { [K in keyof (A & B)]: number };
function counter<T extends object>(extra: T) {
  type Row = Partial<T> & Person;
  return (): { [K in keyof Row]: number } => ({ ...extra }) as never;
}
const count = counter({ score: 1 });
class Table<T extends object> {
  rows() { type Own = Readonly<T>; type Row = Own & Person; return null! as { [K in keyof Row]: number }; }
}
function some<K extends keyof Person>(key: K) {
  type Row = Pick<Person, K> & { z: 1; y: 1 };
  return { key, row: null! as { [P in keyof Row]: number } };
}
class Linked<T extends object> {
  constructor(readonly extra: T) {}
  rows() {
    type Row = { made: number; by?: typeof Linked } & Partial<T> & Person;
    return null! as { [K in keyof Row]: number };
  }
}
export const linked = derived<Ord<ReturnType<Linked<{ score: 1 }>["rows"]>>>();
export const both = derived<Ord<Both<{ score: 1 }, Person>>>();
export const inFunction = derived<Ord<ReturnType<typeof count>>>();
export const inMethod = derived<Ord<ReturnType<Table<{ score: 1 }>["rows"]>>>();
export const picked = derived<Ord<ReturnType<typeof some<"name">>["row"]>>();
`,
    });
    const { diagnostics } = pipelineOf(dir).transform(path.join(dir, "src/main.ts"));
    const refused = diagnostics.filter((d) => d.message.includes("no declaration writes one"));
    expect(refused).toHaveLength(5);
  });

  it("reports TS9706, and caches nothing, when tsc has ended", () => {
    const dir = makeProject(FILES);
    const cache = path.join(dir, "cache");
    const pipeline = pipelineOf(dir, { diskCache: cache });
    pipeline.getProgram().getTypeChecker(); // Opens the project.
    stopApis();
    const { diagnostics } = pipeline.transform(path.join(dir, "src/main.ts"));
    const message = expect.stringContaining(FAILED);
    expect(diagnostics).toEqual([expect.objectContaining({ code: 9706, message })]);
    pipeline.cleanup();
    const kept = fs.existsSync(cache) ? fs.readdirSync(cache) : [];
    // `files.entry` is what the project's files say, not an expansion.
    expect(kept.filter((f) => f.endsWith(".entry") && f !== "files.entry")).toEqual([]);
  });

  it("throws for a node it has no counterpart of, and for a method it doesn't have", () => {
    const { checker, failures, file } = open({
      "main.ts": "export const a = 1;\nexport const b = a;\n",
    });
    const { declarationList } = file.statements[1] as ts.VariableStatement;
    const [declaration] = declarationList.declarations;
    (declaration as { end: number }).end--;
    expect(() => checker.getTypeAtLocation(declaration)).toThrow(
      /no counterpart of the VariableDeclaration at .*main\.ts:2:14/
    );
    expect(() => checker.getJsxIntrinsicTagNamesAt(file)).toThrow("getJsxIntrinsicTagNamesAt");
    expect(failures.first?.message).toContain("no counterpart");
    // What TypeScript 6 has no answer for either isn't a failure.
    const made = ts.factory.createIdentifier("a");
    expect(checker.getSymbolAtLocation(made)).toBeUndefined();
    expect(checker.typeToString(checker.getTypeAtLocation(made))).toBe("any");
    // It may have one for a tree of the caller's own.
    const own = ts.createSourceFile("own.ts", "own;", ts.ScriptTarget.ES2022, true);
    expect(() => checker.getTypeAtLocation(own.statements[0])).toThrow(
      /a tree that isn't the prog/
    );
  });

  it("finds a declaration inside a cast of a JavaScript file that nothing was asked about", () => {
    const { program, checker, failures, file } = open(
      {
        "lib.js": `export const { box } = { box: /** @satisfies {Record<string, () => number>} */ ({ inner() { return 1; } }) };
`,
        "main.ts": `import { box } from "./lib.js";\nexport const n = box.inner();\n`,
      },
      JAVASCRIPT
    );
    const [, statement] = file.statements;
    const call = (statement as ts.VariableStatement).declarationList.declarations[0].initializer;
    const method = ((call as ts.CallExpression).expression as ts.PropertyAccessExpression).name;
    const declared = checker.getSymbolAtLocation(method)?.valueDeclaration;
    expect(failures.first).toBeUndefined();
    expect(declared?.getText()).toBe("inner() { return 1; }");
    expect(declared).toBe(program.getTypeChecker().getSymbolAtLocation(method)?.valueDeclaration);
  });

  /** An expression that is too deep to go through by recursion. */
  const LONG = `export const long = ${Array(5000).fill("1").join(" + ")};\n`;

  it("reads a JavaScript file with a very long expression", () => {
    const main = `import "typesugar/required";
import { fieldNames, typeInfo } from "typesugar";
import type { Point, Task } from "./types.js";
export const all = [fieldNames<Point>(), typeInfo<Point>(), fieldNames<Task>(), typeInfo<Task>()];
`;
    const types = `${LONG}
export class Point { x = 1; name = "a"; }
/**
 * @typedef {object} Task
 * @property {() => void} done
 */
`;
    const dir = makeProject({ "main.ts": main, "types.js": types }, { allowJs: true });
    const result = pipelineOf(dir).transform(path.join(dir, "src/main.ts"));
    process.env.TYPESUGAR_CHECKER = "built-in";
    const six = createPipeline(path.join(dir, "tsconfig.json"), {});
    expect(result.diagnostics).toEqual([]);
    expect(result.code).toContain('["x", "name"]');
    expect(result.code).toContain('["done"]');
    expect(result.code).toBe(six.transform(path.join(dir, "src/main.ts")).code);
  });

  it.each([
    ["a property without its name", "function(): void"],
    ["a property without its name", "module:foo"],
    ["a function instead of an object", "{ n: number, cb: function(): void }"],
  ])("asks TypeScript 6 where TypeScript 7 reads %s in a comment: %s", (_, unread) => {
    const types = (type: string) =>
      `/**\n * @typedef {object} Task\n * @property {${type}} done\n */\nexport {};\n`;
    const text = `import "typesugar/required";
import { fieldNames, typeInfo } from "typesugar";
import type { Task } from "./types.js";
export const task = [fieldNames<Task>(), typeInfo<Task>()];
`;
    const files = { "main.ts": text, "types.js": types("() => void"), "long.js": LONG };
    // Without `checkJs`, 7 doesn't report the type that it can't read.
    const dir = makeProject(files, { allowJs: true });
    const [main, js] = ["main.ts", "types.js"].map((name) => path.join(dir, "src", name));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const pipeline = pipelineOf(dir);
    pipeline.transform(main);
    expect(warn).not.toHaveBeenCalled();

    fs.writeFileSync(js, types(unread));
    pipeline.invalidate(js);
    const edited = pipeline.transform(main);
    const place = `/src/types.js:3:15. Macros ask TypeScript 6's checker`;
    const said = `it can't read the type \`${unread.match(/function.*void|module.*/)![0]}\` at `;
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(said));
    if (!unread.startsWith("{")) expect(warn).toHaveBeenCalledWith(expect.stringContaining(place));

    const anew = pipelineOf(dir).transform(main);
    process.env.TYPESUGAR_CHECKER = "built-in";
    const six = createPipeline(path.join(dir, "tsconfig.json"), {}).transform(main);
    expect(six.code).toContain('["done"]');
    for (const { code, diagnostics } of [edited, anew]) {
      expect(diagnostics).toEqual([]);
      expect(code).toBe(six.code);
    }
  });

  it("knows what JavaScript declares in its comments, where TypeScript 6 has it", () => {
    const { program, checker, failures } = open(javaScript(), JAVASCRIPT);
    const place = (node: ts.Node) =>
      `${ts.SyntaxKind[node.kind]} ${path.basename(node.getSourceFile().fileName)} ${node.pos}`;
    const about = (checker: ts.TypeChecker, node: ts.Node) => {
      const type = checker.getTypeAtLocation(node);
      const symbols = [
        checker.getSymbolAtLocation(node),
        type.aliasSymbol,
        ...type.getProperties(),
      ];
      const signatures = type.getCallSignatures().map((signature) => signature.declaration);
      const declarations = [
        ...symbols.flatMap((s) => [...(s?.declarations ?? []), s?.valueDeclaration]),
        ...signatures,
      ];
      return [
        checker.typeToString(type),
        ...declarations.flatMap((d) =>
          d && /\.js$/.test(d.getSourceFile().fileName) ? place(d) : []
        ),
      ];
    };
    const seen = new Set<string>();
    const visit = (node: ts.Node, isInComment: boolean): void => {
      const seven = about(checker, node);
      seven.forEach((text) => seen.add(text.split(" ")[0]));
      // Not the same: a tag's type, which only 7 has, and `this`, which 7 has a declaration for.
      const isTheSame = !isInComment && node.getText() !== "this";
      if (isTheSame) expect([place(node), ...seven]).toEqual([place(node), ...about(six, node)]);
      if (ts.isTypeNode(node)) checker.getTypeFromTypeNode(node);
      for (const doc of (node as { jsDoc?: ts.Node[] }).jsDoc ?? []) visit(doc, true);
      ts.forEachChild(node, (child) => visit(child, isInComment));
    };
    const six = program.getTypeChecker();
    for (const file of program.getSourceFiles()) {
      if (/(options|tags)\.js$/.test(file.fileName)) {
        file.statements.forEach((node) => visit(node, false));
      }
    }
    expect(failures.first).toBeUndefined();
    for (const kind of [
      "JSDocTypedefTag",
      "JSDocPropertyTag",
      "JSDocSignature",
      "JSDocCallbackTag",
    ]) {
      expect([...seen]).toContain(kind);
    }
  });

  it("has no answer, and no failure, where the two parsers go on differently after a syntax error", () => {
    // A doc comment without its first line, and a decorator that nothing follows.
    const { checker, failures, file } = open({
      "main.ts": " * Types of @scope/name\n *\n */\nexport const a = 1;\nfunction f(@dec",
    });
    const kinds = new Set<ts.SyntaxKind>();
    const visit = (node: ts.Node): void => {
      kinds.add(node.kind);
      checker.getTypeAtLocation(node);
      const symbol = checker.getSymbolAtLocation(node);
      expect(symbol?.declarations ?? []).not.toContain(undefined);
      ts.forEachChild(node, visit);
    };
    visit(file);
    expect(kinds).toContain(ts.SyntaxKind.MissingDeclaration);
    expect(failures.first).toBeUndefined();
  });

  it("knows that an answer was left unread, also when there was no stack left to say so", () => {
    const failures = new Failures({ version: "7.1.2" } as Api);
    const outOfStack = () => {
      throw new RangeError("Maximum call stack size exceeded");
    };
    vi.spyOn(failures, "record").mockImplementationOnce(outOfStack);
    // A macro may catch this one: it is what TypeScript 6's checker would throw.
    expect(() => failures.ask("getPropertiesOfType", outOfStack)).toThrow(RangeError);
    const next = vi.fn();
    expect(() => failures.ask("getTypeAtLocation", next)).toThrow(
      /the stack ran out during getPropertiesOfType/
    );
    expect(next).not.toHaveBeenCalled();
    expect(failures.first?.message).toContain("the stack ran out during getPropertiesOfType");
  });

  it("doesn't ask a process again that has an answer left unread", () => {
    const { checker, file } = open({ "main.ts": "export const a = { b: 1 };" });
    const read = vi
      .spyOn(process.getBuiltinModule("node:fs"), "readSync")
      .mockImplementationOnce(() => {
        throw new RangeError("Maximum call stack size exceeded");
      });
    const write = vi.spyOn(process.getBuiltinModule("node:fs"), "writeSync");
    expect(() => checker.getSymbolsInScope(file, ts.SymbolFlags.Enum)).toThrow(/stack ran out/);
    read.mockRestore();
    expect(() => checker.getTypeAtLocation(file.statements[0])).toThrow(/stack ran out/);
    // Only the question. On Windows, another message would wait for ever, one to let go of a snapshot too.
    expect(write).toHaveBeenCalledTimes(1);
    write.mockRestore();
    const next = open({ "main.ts": "export const a = { b: 1 };" });
    expect(next.checker.getSymbolAtLocation(next.file)?.exports?.size).toBe(1);
  });

  it("knows what the names in a printed type stand for", () => {
    const shadowed = "class L { inner = 1 }";
    const { program, checker, failures, file } = open({
      "x.ts": `export interface Foo { foreign: 1 }
type Maybe<T> = T | null;
export function far(): Maybe<Foo> | "gone" { return null; }`,
      "main.ts": `import { far, type Foo as FF } from "./x";
type Maybe<T> = T | 0;
function find(): Maybe<L> | "gone" { return 0; }
export class L { outer = 1 }
export interface Foo { local: 1 }
export function index() { ${shadowed} return {} as { [k: string]: L }; }
export function guard() { ${shadowed} return (x: unknown): x is L => x instanceof L; }
export function own() { ${shadowed} return function (this: L) { return 1; }; }
export function mapped<T>() { ${shadowed} return {} as { [K in keyof T]: L }; }
export function plain() { ${shadowed} return { a: new L() }; }
export function outer() { return { a: new L() }; }
export function both(): { a: Foo; b: FF } { return null!; }
export function called() { return { near: () => find(), far: () => far(), same: far }; }
`,
    });
    const nameable = (c: ts.TypeChecker) =>
      file.statements
        .filter(ts.isFunctionDeclaration)
        .slice(1)
        .map((declaration) => {
          const type = c.getReturnTypeOfSignature(c.getSignatureFromDeclaration(declaration)!);
          const node = c.typeToTypeNode(type, file, ts.NodeBuilderFlags.NoTruncation)!;
          return [declaration.name!.text, isTypeNodeNameableAt(c, node, file)];
        });
    expect(Object.fromEntries(nameable(checker))).toEqual({
      ...{ index: false, guard: false, own: false, mapped: false, plain: false },
      ...{ outer: true, both: true, called: true },
    });
    expect(nameable(checker)).toEqual(nameable(program.getTypeChecker()));
    expect(failures.first).toBeUndefined();
  });

  const NO_LIB = `interface Array<T> { length: number } interface String {} interface Boolean {}
interface Number {} interface Function {} interface CallableFunction {} interface Object {}
interface NewableFunction {} interface RegExp {} interface IArguments {} declare var glob: number;`;
  it.each<[string, Record<string, string>, Record<string, unknown>]>([
    [
      "a namespace, enum and interface that other files add to",
      {
        "more.ts": `namespace N { export const there = 1; export interface T {} }
enum E { There = 1 } interface I<A> { there: A }`,
        "main.ts": `namespace N { export const here = 1; export function f() { return there; } }
enum E { Here } interface I<A> { here: A }`,
      },
      {},
    ],
    [
      "a module that another file augments",
      {
        "more.ts": `export {}; declare module "./main" { interface More {} }`,
        "main.ts": "export function f() { return 1; }",
      },
      {},
    ],
    [
      "exports, which have a symbol of their own in their file",
      {
        "main.ts": `export default function named() { return 1; }
export interface I { a: I } export class C {} export const c = 1; interface Own {}
export namespace N { export type T = I; export const t = c; }`,
      },
      {},
    ],
    [
      "globals without a library",
      { "lib.ts": NO_LIB, "main.ts": "export function f(x: number) { return x; }" },
      { noLib: true },
    ],
  ])("lists the names in scope: %s", (_name, files, options) => {
    const { program, checker, failures, file } = open(files, options);
    const six = program.getTypeChecker();
    const visit = (node: ts.Node) => {
      for (const meaning of [ts.SymbolFlags.Value, ts.SymbolFlags.Type, ts.SymbolFlags.Namespace]) {
        const inScope = (c: ts.TypeChecker) => {
          const own = c.getSymbolsInScope(node, meaning).flatMap((s) => {
            const isOwn = s.declarations?.some((d) => d.getSourceFile() === file);
            // The symbol, its type and the exported one it stands for.
            const exported = c.getExportSymbolOfSymbol(s);
            const types = [s, exported].map((of) => c.typeToString(c.getDeclaredTypeOfSymbol(of)));
            return isOwn ? [[s.name, s.flags, s === exported, ...types].join()] : [];
          });
          const names = c.getSymbolsInScope(node, meaning).map((s) => s.name);
          return [...new Set(names)].sort().concat(own.sort());
        };
        expect(inScope(checker), node.getText()).toEqual(inScope(six));
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    expect(failures.first).toBeUndefined();
  });

  it("reads a linked package as typesugar rewrote it", () => {
    const dir = makeProject({
      "main.ts": `import { Eq } from "@typesugar/std";
import type { Holder, ArrayF } from "linked";
export declare const held: Holder<ArrayF>;
export const value = held.value;
/** @derive(Eq) */
export interface User { id: Holder<ArrayF>["id"] }
`,
    });
    const linked = path.join(dir, "linked");
    fs.mkdirSync(linked);
    fs.writeFileSync(
      path.join(linked, "package.json"),
      `{"name":"linked","type":"module","exports":"./index.ts"}`
    );
    fs.writeFileSync(
      path.join(linked, "index.ts"),
      `import type { Kind, TypeFunction } from "@typesugar/type-system";
export interface ArrayF extends TypeFunction { _: this["__kind__"][] }
export interface Holder<F> { value: F<number>; id: number }
`
    );
    fs.symlinkSync(linked, path.join(dir, "node_modules/linked"), "dir");
    const main = path.join(dir, "src/main.ts");
    const pipeline = pipelineOf(dir);
    const program = pipeline.getProgram();
    const declaration = program.getSourceFile(main)!.statements[3] as ts.VariableStatement;
    const { name } = declaration.declarationList.declarations[0];
    const typeIn = (c: ts.TypeChecker) => c.typeToString(c.getTypeAtLocation(name));
    expect(typeIn(program.getTypeChecker())).toMatch(/^Kind<ArrayF, number>$/);
    expect(pipeline.transform(main).diagnostics).toEqual([]);
  });

  it("fails the command when a macro goes on without its answer", async () => {
    const dir = makeProject(
      {
        "main.ts": `import "@typesugar/contracts/syntax";
import { contract } from "@typesugar/contracts";
@contract
export function set(x: Set<number>): Set<number> { ensures: { [...result].every((v) => v > 0); } return x; }
`,
      },
      { noEmitOnError: true, declaration: true }
    );
    const env = { TYPESUGAR_CHECKER: "project" };
    const runs = await Promise.all(
      [
        ["check"],
        ["check", "--json"],
        ["build", "--cache", path.join(dir, "cache")],
        ["expand", "src/main.ts"],
        ["expand", "--ast", "src/main.ts"],
      ].map((args) => runCli(dir, args, env))
    );
    for (const [i, { code, output }] of runs.entries()) {
      // Once (`--json` prints it to both outputs), and without the macro's own error,
      // which blames the condition.
      expect(output.split(FAILED)).toHaveLength(i === 1 ? 3 : 2);
      expect(output).toContain("it can't make the type of an array of `number`");
      expect(output).not.toContain("TS9999");
      expect(code).toBe(1);
    }
    expect(runs[0].output).toContain("error TS9706");
    const { diagnostics } = JSON.parse(runs[1].stdout);
    expect(diagnostics).toEqual([expect.objectContaining({ code: "TS9706", severity: "error" })]);
    // Nothing is written from what the macro made: no output, declarations or cache.
    const written = ["out", "cache", ".typesugar-cache"]
      .map((name) => path.join(dir, name))
      .filter((folder) => fs.existsSync(folder))
      .flatMap((folder) => fs.readdirSync(folder, { recursive: true, encoding: "utf-8" }));
    expect(written.filter((f) => /\.\w+$/.test(f))).toEqual([]);
  });

  it("isn't used unless the configuration asks for it, nor by a host that doesn't", () => {
    const dir = makeProject(FILES);
    const project = path.join(dir, "tsconfig.json");
    const isBuiltIn = (pipeline: TransformationPipeline) => {
      const program = pipeline.getProgram();
      const node = program.getSourceFile(path.join(dir, "src/id.ts"))!.statements[0];
      return !("seven" in program.getTypeChecker().getTypeAtLocation(node));
    };
    expect(isBuiltIn(createPipeline(project, { projectChecker: true }))).toBe(true);
    expect(isBuiltIn(pipelineOf(dir, { projectChecker: false }))).toBe(true);
    expect(isBuiltIn(pipelineOf(dir))).toBe(false);
  });

  it.each([
    ["project", "it needs TypeScript 7.1 or later, and the project has TypeScript 6."],
    ["projct", `"built-in" or "project", not "projct"`],
  ])("falls back to TypeScript 6's, and says so: %s", async (checker, message) => {
    const dir = makeProject(FILES, {}, typescript6);
    const { code, output } = await runCli(dir, ["check"], { TYPESUGAR_CHECKER: checker });
    expect(output).toContain(message);
    expect(output.match(/\[typesugar\]/g)).toHaveLength(1);
    expect(code).toBe(0);
  });

  describe.each([
    ["GOGC", "200"],
    ["GOMAXPROCS", "4"],
  ])("%s", (name, usual) => {
    const { spawn: original } = childProcess;
    const { availableParallelism } = os;
    const before = process.env[name];
    const set = (value: string | undefined) => {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    };
    let started: (string | undefined)[];
    beforeAll(() => {
      childProcess.spawn = ((...args: Parameters<typeof spawn>) => {
        started.push((args[2]?.env ?? process.env)[name]);
        return original(...args);
      }) as typeof spawn;
      os.availableParallelism = () => 8; // CI's machines have four cores, which need no limit.
      syncBuiltinESMExports();
    });
    afterEach(() => config.reset());
    afterAll(() => {
      childProcess.spawn = original;
      os.availableParallelism = availableParallelism;
      syncBuiltinESMExports();
      set(before);
    });

    it.each([
      ["is typesugar's for TypeScript 7's process only", undefined, usual],
      ["stays what the user has set", "75", "75"],
      ["stays what the user has set, even to nothing", "", ""],
    ])("%s", (_name, own, expected) => {
      set(own);
      config.set({ checker: "project" });
      started = [];
      open({ "main.ts": "export {};\n" });
      expect(started).toEqual([expected]);
      expect(process.env[name]).toBe(own);
    });

    // The check of the expanded code has the process first, and macros ask it later.
    it.each([
      ["project", usual],
      ["built-in", name === "GOGC" ? usual : undefined],
    ] as const)("is set for the process that checks, with `checker: %j`", (checker, expected) => {
      set(undefined);
      config.set({ checker });
      started = [];
      const configFile = path.join(makeProject({ "main.ts": "export {};\n" }), "tsconfig.json");
      expect(projectProgramMaker(configFile)).toBeDefined();
      expect(started).toEqual([expected]);
    });
  });
});
