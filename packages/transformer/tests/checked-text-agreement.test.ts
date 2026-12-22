/**
 * What the JavaScript erases is still in the text that is type-checked
 * (core's erased-expression.ts), so TypeScript infers, narrows and types it.
 * The CLI, the bundler plugins' strict check and the editor each check that
 * text, and must report the same errors, at the user's code: exactly the ones
 * marked in the cases below. A marker stands before the token: `[TS2339]nope`.
 *
 * The editor is a real tsserver with the built plugin, the CLI the built one
 * (`pnpm build`).
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as ts from "typescript";
import { createPipeline } from "../src/pipeline.js";
import { TsServer, hasPluginBuild, writePluginProbe } from "./tsserver-harness.js";

const pkgRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(pkgRoot, "..", "..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");
const hasBuild = hasPluginBuild && fs.existsSync(cliPath);

const VALUES = path.join(__dirname, "fixtures", "opaque-values");
const fixture = (name: string) => fs.readFileSync(path.join(VALUES, name), "utf-8");

const HELPERS: Record<string, string> = {
  // Every way to write a tag and its `value`: no error in any of them.
  "types.ts": fixture("types.ts"),
  "geo.ts": fixture("geo.ts"),
  "geo2.ts": fixture("geo2.ts"),
  "uses.ts": fixture("uses.ts"),
  "box.ts": `import "typesugar";
/** @opaque A */
export interface Box<A> { value: A }
export function Box<A>(a: A): Box<A> { return a as unknown as Box<A>; }
/** @opaque number */
export interface Fixed { readonly value: number }
export function Fixed(n: number): Fixed { return n as unknown as Fixed; }
/** @opaque A | null */
export interface Opt<A> { readonly value: A | null }
/** @opaque (a: A) => B */
export interface Fnn<A, B> { readonly value: (a: A) => B }
export function Fnn<A, B>(f: (a: A) => B): Fnn<A, B> { return f as unknown as Fnn<A, B>; }
interface Inner { k: number; o?: { z: string } }
export function inner(): Inner { return { k: 4, o: { z: "z" } }; }
export function makeInner(): Box<Inner> { return Box({ k: 4, o: { z: "z" } }); }
export const holder: { b: Box<Inner>; o?: { b: Box<Inner> } } = { b: Box({ k: 9 }), o: { b: Box({ k: 8 }) } };
`,
  "shared.ts": `import "typesugar";
import { Box } from "./box.js";
export let shared = Box(1);
`,
  // A declaration file no package specifier reaches: its companions can't be imported.
  "num.d.ts": `/** @opaque number */
export interface Num { readonly value: number; plus(o: Num): Num }
export declare function Num(n: number): Num;
export declare function plus(a: Num, b: Num): Num;
`,
  "num.js": `export const Num = (n) => n, plus = (a, b) => a + b;
`,
  "names.ts": `export * as ns from "./shared.js";
`,
};

const FP = `import "@typesugar/std/syntax/match";
import { Some, None, type Option } from "@typesugar/fp";
import { Fnn } from "./box.js";
type Actor = { kind: "bot"; id: number } | { kind: "user"; name: string };
`;
const BOX = `import { Box, Fixed, holder, inner, makeInner, type Opt } from "./box.js";
`;

/** Each case is a file; no marker, no error. */
const CASES: Record<string, string> = {
  "constructors in a match arm": `${FP}export function lit(path: string): Option<string> {
  match: switch (path) { case /^\\/api\\//: return Some(path); default: return None; }
}
export function destructured(xs: Actor[]): Option<string> {
  match: switch (xs[0]) {
    case { kind: "user" }: { const [head] = xs; return head.kind === "user" ? Some(head.name) : None; }
    default: return None;
  }
}
export function fn(a: Actor): Fnn<string, string> {
  match: switch (a) {
    case { kind: "user", name }: return Fnn((hello) => hello + name);
    default: return Fnn((hello) => hello);
  }
}
export const lazy: Option<Fnn<number, string>> = Some(Fnn((x) => x.toFixed(1)));`,
  "a wrong member in a constructor's argument": `${FP}export function a(path: string): Option<string> {
  match: switch (path) { case /^\\/api\\//: return Some(path.[TS2339]nope); default: return None; }
}
export function b(x: Actor): Fnn<string, string> {
  match: switch (x) {
    case { kind: "user", name }: return Fnn((hello) => hello.[TS2339]nope + name);
    default: return Fnn((hello) => hello);
  }
}`,
  "a value of the wrong type": `${FP}export function a(x: Actor, admin: boolean): Option<Actor> {
  const { kind } = x;
  match: switch (kind) { case "user" && admin: [TS2322]return Some(42); default: return None; }
}
export function b(path: string): Option<number> {
  match: switch (path) { case /^\\/api\\//: [TS2322]return Some(path); default: return None; }
}
export function c(path: string): number {
  match: switch (path) { case /^\\/api\\//: { const [TS2322]n: number = None; return n; } default: return 0; }
}
export function d(x: Actor): Fnn<string, string> {
  match: switch (x) {
    case { kind: "user", name }: [TS2322]return Fnn((hello) => hello.length + name.length);
    default: return Fnn((hello) => hello);
  }
}`,
  "methods of an erased value": `${FP}export const a = Some(1).map((x) => x.[TS2339]nope);
export const [TS2322]b: Option<string> = Some(1).map((x) => x + 1);
export const ok: Option<string> = Some(1).map((x) => x.toFixed(1)).filter((s) => s.length > 0);
export function f(o: Option<number>) {
  const [TS2322]c: string = o.getOrElse(() => 1);
  return [o.filter((x) => x.[TS2339]length > 0), c];
}`,
  "narrowing through an accessor": `${BOX}interface Node2 { b: Box<{ k: number; o?: { z: string } }>; s: string }
export function narrow(n: Node2 | undefined, o: Opt<number>) {
  if (n?.b.value.o) { const { o: q } = n.b.value; return n.b.value.o.z + n.s + q.z; }
  if (o.value !== null) return o.value.toFixed(1);
  return n?.b.value.o?.z ?? "";
}
export function not(b: Box<{ o?: { z: string } }>) {
  if (b.value.o) return b.value.o.z;
  return [TS18048]b.value.o.z;
}
export const z = [TS2532]Box(inner()).value.o.z;
export const nope = makeInner().value.[TS2339]nope;`,
  "optional chains": `${BOX}export function ok(h: typeof holder | undefined, b?: Box<{ k: number; f(): number }> | null) {
  const a: number | undefined = h?.o?.b.value.k;
  const c: number | undefined = b?.value.f();
  const d: { k: number } | undefined = b?.value;
  return [a, c, d, b?.value!.k, b?.value["k"]];
}
export function bad(h: typeof holder, b?: Box<{ k: number }>) {
  const [TS2322]x: number = h.o?.b.value.k;
  const y = [TS18048]h.o.b.value.k;
  const [TS2322]w: string = b?.value.k;
  return [x, y, w];
}`,
  "writes the checker allows": `${BOX}export function writes(a: Box<number>[], p: Box<number>) {
  let q = Box(1), i = 0;
  q.value = 2; q.value += 3; q.value++; --q.value; p.value = 7;
  a[0].value = 1; a[i++].value = 4; a[i]!.value++;
  [q.value, p.value] = [p.value, q.value];
  ({ x: q.value } = { x: 9 });
  for (q.value of [1, 2, 3]) i += q.value;
  (q as Box<number>).value = 5;
  return [q.value, p.value, i];
}
export let nested = Box(Box(1));
nested.value.value = 3;`,
  "writes after a guard": `${BOX}interface St { n: { b: Box<number | null> } }
export function guarded(st: St, o: { b: Box<number | null> }, xs: Box<number | null>[]) {
  if (o.b.value !== null) o.b.value += 1;
  if (o.b.value) o.b.value++;
  if (st.n.b.value !== null) st.n.b.value = st.n.b.value + 1;
  if (xs[0].value !== null) xs[0].value -= 1;
  o.b.value = null;
  return [TS18047]o.b.value + 1;
}
interface Link { next: Link | null }
export function walk(st: { cur: Box<Link | null> }) {
  let n = 0;
  while (st.cur.value) { n++; st.cur.value = st.cur.value.next; }
  return n;
}`,
  "writes it doesn't": `import { shared } from "./shared.js";
${BOX}interface R { readonly b: Box<number>; m: Box<number> }
const c = Box(1);
[TS2588]c.value = 2;
[TS2632]shared.value = 2;
export function f(r: R, x: Fixed) {
  r.[TS2540]b.value = 1;
  r.m.value = 1;
  x.[TS2540]value = 2;
  (r.[TS2540]b as Box<any>).value = 4;
  [r.[TS2540]b.value] = [1];
  for (r.[TS2540]b.value of [1, 2]);
}
export class C {
  readonly r = Box(1);
  #p = Box(2);
  constructor() { this.r.value = 5; }
  go() {
    this.[TS2540]r.value = 1;
    [TS2322]this.#p.value = "x";
    return this.#p.value++;
  }
}
let b = Box(1);
[TS2322]b.value = "s";`,
  "writes through a module's namespace object": `import * as shared from "./shared.js";
import { ns } from "./names.js";
shared.[TS2540]shared.value = 1;
ns.shared.[TS9228]value = 1;
const held = shared;
held.shared.[TS9228]value = 1;
export async function f() {
  const m = await import("./shared.js");
  m.shared.[TS9228]value = 1;
  return [ns.shared.value, m.shared.value];
}`,
  "a type of a declaration file that no specifier reaches": `import { Num } from "./num.js";
export const total = (a: Num, b: Num) => a.[TS9228]plus(b).value;`,
  "undefined for a parameter with a default": `import { tailrec } from "typesugar";
/** @tailrec */
export function f(n: number, from: number = 7): number {
  return n === 0 ? from : f(n - 1, undefined);
}
/** @tailrec */
export function g(n: number, from: number = 7): number {
  return n === 0 ? from : g(n - 1, [TS2322]"x");
}
// The next argument is made from the parameter it replaces.
/** @tailrec */
export function h(n: number, acc: bigint = 1n, last?: bigint): bigint {
  return n === 0 ? acc + (last ?? 0n) : h(n - 1, acc * 2n, acc);
}
/** @tailrec */
export function i<T>(n: number, x: T, seen: T[] = [], f = (t: T) => [t]): T[] {
  return n === 0 ? seen : i(n - 1, x, [...seen, ...f(x)], (t) => [t, ...seen]);
}`,
  "a value that isn't the representation's": `interface HasValue<T> { readonly value: T }
/** @opaque number */
export interface Inherited extends HasValue<number> { half(): number }
/** @opaque string */
export interface Wrong { [TS9999]readonly value: number }
export type Without<T> = { [K in keyof T as K extends "x" ? never : K]: T[K] };
/** @opaque Nowhere */
export interface Unread { [TS9999]readonly value: { y: 2 } }
/** @opaque Without<{ x: 1; y: 2 }> */
export interface Rest { readonly value: { y: 2 } }
/** @opaque = 3 */
export interface [TS9999]Untyped { readonly value: number }
/** @opaque Without<{ x: 1; y: 2 }> */
export interface Same { readonly value: Without<{ x: 1; y: 2 }> }
// In the types' own module, so \`i.value\` and \`s.value\` aren't erased either.
export function f(i: Inherited, w: Wrong, u: Unread, s: Same) {
  return [i.[TS9228]value, i.[TS9228]half(), w.[TS9228]value, u.[TS9228]value, s.[TS9228]value];
}`,
  "constructors marked as returning their argument": `/** @opaque number */
export interface Num { readonly value: number }
/** @opaque-identity */
export function Num(n: number): Num { return n as unknown as Num; }
/** @opaque-identity */
[TS9999]export function Checked(n: number): Num { if (n < 0) throw new Error(); return n as unknown as Num; }
/** @opaque-identity */
export const [TS9999]Arrow = (n: number): Num => n as unknown as Num;
/** @opaque-identity */
[TS9999]export function lower(n: number): Num { return n as unknown as Num; }
/** @opaque-identity */
[TS9999]export function Plain(n: number): number { return n; }
/** @opaque-identity */
[TS9999]export function Half(n: number): Num;
export function Half(n: string): Num;
export function Half(n: number | string): Num { return n as unknown as Num; }
export namespace Units {
  /** @opaque-identity */
  [TS9999]export function Inner(n: number): Num { return n as unknown as Num; }
}`,
  "a constructor called wrongly": `${BOX}export const s = Box<string>([TS2345]1).value;
export const [TS2322]t: string = Box(1).value;`,
  "reads that are not erased": `${BOX}export function f(b: Box<number>) {
  const { [TS9228]value } = b;
  const e = b[[TS9228]"value"];
  return [value, e, b.value + b.value];
}`,
  "nothing expanded": `import { holder } from "./box.js";
export const { [TS9228]value } = holder.b;`,
  "nothing expanded nor imported from typesugar": `import { holder } from "./box.js";
export const { [TS9228]value } = holder.b;`,
};

/** The cases without `import "typesugar"`. */
const PLAIN = new Set(["nothing expanded nor imported from typesugar"]);

const fileOf = (name: string) => `${name.replace(/\W+/g, "-")}.ts`;
const expected = new Set<string>();
const sources: Record<string, string> = { ...HELPERS };
for (const [name, marked] of Object.entries(CASES)) {
  const lines = `${PLAIN.has(name) ? "" : 'import "typesugar";'}\n${marked}\n`
    .split("\n")
    .map((line, i) => {
      for (;;) {
        const marker = /\[(TS\d+)\]/.exec(line);
        if (!marker) return line;
        expected.add(`${fileOf(name)}(${i + 1},${marker.index + 1}) ${marker[1]}`);
        line = line.replace(marker[0], "");
      }
    });
  sources[fileOf(name)] = lines.join("\n");
}
const sorted = (errors: Iterable<string>) => [...new Set(errors)].sort();

describe.skipIf(!hasBuild)("the errors of erased code", () => {
  let root: string;
  const src = (name: string) => path.join(root, "src", name);

  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-agree-")));
    fs.mkdirSync(path.join(root, ".git"));
    fs.mkdirSync(path.join(root, "src"));
    fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(root, "node_modules"), "dir");
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ type: "module", typesugar: { requiredGuard: "off" } })
    );
    fs.writeFileSync(
      path.join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          strict: true,
          skipLibCheck: true,
          noEmit: true,
          types: [],
        },
        include: ["src"],
      })
    );
    for (const [name, text] of Object.entries(sources)) fs.writeFileSync(src(name), text);
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it("typesugar check --check=expanded", { timeout: 120_000 }, () => {
    const r = spawnSync(process.execPath, [cliPath, "check", "--check=expanded"], {
      cwd: root,
      encoding: "utf-8",
    });
    const output = r.stdout + r.stderr;
    const errors = output.matchAll(/([\w-]+\.ts)(\(\d+,\d+\)): error (TS\d+)/g);
    expect(sorted([...errors].map((m) => `${m[1]}${m[2]} ${m[3]}`)), output).toEqual(
      sorted(expected)
    );
  });

  it("a bundler plugin's strict check", { timeout: 120_000 }, () => {
    const pipeline = createPipeline(path.join(root, "tsconfig.json"), { strict: true });
    const at = (name: string, text: ts.SourceFileLike, start: number, code: number) => {
      const { line, character } = ts.getLineAndCharacterOfPosition(text, start);
      return `${name}(${line + 1},${character + 1}) TS${code}`;
    };
    const errors = pipeline
      .strictTypecheck()
      .map((d) => at(path.basename(d.file!.fileName), d.file!, d.start!, d.code));
    // A macro's own errors: the plugin reports those as it transforms each file.
    for (const [name, text] of Object.entries(sources)) {
      const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest);
      for (const d of pipeline.transform(src(name)).diagnostics) {
        if (d.severity === "error") errors.push(at(name, file, d.start, d.code ?? 9999));
      }
    }
    expect(sorted(errors)).toEqual(sorted(expected));
    // The bundler itself gets the erased code.
    const { code, checked } = pipeline.transform(src("optional-chains.ts"));
    expect(code).toContain("h?.o?.b.k;");
    expect(checked?.code).toContain("h?.o?.b.value.k;");
  });

  it("the editor", { timeout: 180_000 }, async () => {
    const server = new TsServer(root, writePluginProbe(root));
    const errors: string[] = [];
    try {
      // One at a time, as a user opens them: later files join the open project.
      for (const name of Object.keys(sources)) {
        server.open(src(name));
        for (const d of await server.semanticDiagnostics(src(name))) {
          if (d.category !== "error") continue;
          errors.push(`${name}(${d.start.line},${d.start.offset}) TS${d.code}`);
        }
      }
    } finally {
      await server.exit();
    }
    expect(sorted(errors)).toEqual(sorted(expected));
  });
});
