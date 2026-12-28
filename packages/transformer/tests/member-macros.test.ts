/**
 * A macro called as a member (`config.when(…)`, `T.pipe(…)` on a namespace, the start of a
 * chain) is found from its receiver by the checker, which knows nothing of a node that a macro
 * made or of a copy of the file. So each is called here where typesugar rewrites the file's text
 * before the macros run, inside what another macro takes, and through the editor plugin. (The
 * bundler plugin's case is in its bundlers.test.ts.) One that isn't found stays in the output,
 * where it throws or gives the wrong value.
 */
import { describe, expect, it, vi } from "vitest";
import * as path from "node:path";
import * as ts from "typescript";
import init, { SHOW_TRANSFORMED_REQUEST } from "../src/language-service.js";
import { errors, transformOne } from "./audit/_harness.js";
import "@typesugar/macros";
import "@typesugar/std/macros";
import "@typesugar/contracts/macros";
import "@typesugar/validate/macros";

const IMPORTS = `
import { cfg, config, implicit, pipe } from "typesugar";
import { match, type Eq } from "@typesugar/std";
import * as T from "typesugar";
import * as S from "@typesugar/std";
import * as V from "@typesugar/validate";
`;

/** Each is a string, and uses the number `n`. */
const CALLS = {
  "config.when": `config.when("no.such.setting", "on", "off")`,
  "a namespace's function": `T.pipe(n, String)`,
  "a namespace's function that is called again": `String(V.is<string>()(String(n)))`,
  "the start of a chain": `S.match(n).case(1).then("one").else("more")`,
};
const LEFT = /config\.when\(|T\.pipe\(|V\.is(<|\()|S\.match\(/;

/** Where the call stands. The first three have the text of the file rewritten before the macros run. */
const PLACES: Record<string, (call: string) => string> = {
  "beside an F<A>": (call) => `
/** @typeclass */
export interface Functor<F> { map<A, B>(fa: F<A>, f: (a: A) => B): F<B> }
export const r = (n: number) => ${call};`,
  "beside and inside a label expression": (call) => `
import "@typesugar/std/syntax/do";
export const r = (n: number) => {
  const all = seq: { a << [${call}]; b = ${call} } yield: { a + b + ${call} };
  return [all, ${call}];
};`,
  "in the arguments of an extension called as a method": (call) => `
/** @extension */ export function add(a: unknown, b: unknown): string { return String(a) + b; }
export const r = (n: number) => (${call}).add(${call});`,
  "in a function with requires: and ensures:": (call) => `
import "@typesugar/contracts/syntax";
export function r(n: number): string {
  requires: { n > 0 }
  ensures: (out) => out !== "";
  const v = ${call};
  return v;
}`,
  "in a label statement": (call) => `
import "@typesugar/std/syntax/do";
export function r(n: number) {
  seq: { a << [${call}]; }
  yield: { a + ${call} }
}`,
  "in an arm of match": (call) => `
export const r = (n: number) => match(n).case(2).then(${call}).else(${call});`,
  "in the value match takes": (call) => `
export const r = (n: number) => match(${call} as string).case("a").then(1).else(2);`,
  "in the arguments of pipe": (call) => `
export const r = (n: number) => pipe(${call} as string, (v) => v + ${call}, (v) => [v, ${call}]);`,
  "in the branch cfg keeps": (call) => `
export const r = (n: number) => cfg("no.such.setting", 1 as unknown, ${call});`,
  "in a method of an instance, which is inlined when it has no macro": (call) => `
interface Shown<A> { shown(a: A): unknown }
const shown: Shown<number> = { shown: (n: number) => ${call} };
export const r = () => shown.shown(1);`,
  "in a function with an implicit parameter": (call) => `
export interface P { k: number }
/** @impl Eq<P> */
export const eqP: Eq<P> = { equals: (a, b) => a.k === b.k, notEquals: (a, b) => a.k !== b.k };
export function same<A>(a: A, b: A, n: number, E: Eq<A> = implicit()) { return [E.equals(a, b), ${call}]; }
export const r = same<P>({ k: 1 }, { k: 1 }, 1);`,
};

const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  skipLibCheck: true,
  lib: ["lib.es2023.d.ts", "lib.dom.d.ts"],
};

describe.each(Object.entries(PLACES))("a member that is a macro, %s", (_, place) => {
  it.each(Object.entries(CALLS))("%s", (_, call) => {
    const result = transformOne(IMPORTS + place(call), {}, OPTIONS);
    expect(errors(result)).toEqual([]);
    expect(result.code).not.toMatch(LEFT);
    if (place(call).includes("F<A>")) expect(result.code).toContain("Kind<F, A>");
  });
});

it("a method of extend(x) that is called like a macro the file imports is no macro", () => {
  // `x.is(…)`, which `extend(x).is(…)` becomes, is a node that the checker can't be asked about.
  const code = `
import { extend } from "typesugar";
import { is } from "@typesugar/validate";
/** @extension */
import { Points, Box, type Point } from "./lib";
declare const p: Point;
declare const box: Box;
export const r = [is<string>()("a"), extend(p).is(p), extend(box).is(box)];`;
  const lib = `
export interface Point { x: number }
export const Points = { is: (a: Point, b: Point): boolean => a.x === b.x };
export class Box { is(other: Box): boolean { return other === this; } }`;
  const result = transformOne(code, { "lib.ts": lib }, OPTIONS);
  expect(errors(result)).toEqual([]);
  expect(result.code).toContain("Points.is(p, p), box.is(box)]");
});

it("a member that is a macro, in a file of the editor whose text is rewritten", () => {
  const file = path.resolve(__dirname, "__virtual_member_macros__", "main.ts");
  const source =
    IMPORTS +
    PLACES["beside an F<A>"](`[${Object.values(CALLS).join()}]`) +
    PLACES["beside and inside a label expression"](CALLS["config.when"]).replace(" r ", " s ");
  const read = (f: string) => (f === file ? source : ts.sys.readFile(f));
  const host: ts.LanguageServiceHost = {
    getCompilationSettings: () => OPTIONS,
    getScriptFileNames: () => [file],
    getScriptVersion: () => "1",
    getScriptSnapshot: (f) => {
      const text = read(f);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => path.dirname(file),
    getDefaultLibFileName: ts.getDefaultLibFilePath,
    fileExists: (f) => f === file || ts.sys.fileExists(f),
    readFile: read,
  };
  let show: ((request: unknown) => { response: unknown }) | undefined;
  init({ typescript: ts }).create({
    languageService: ts.createLanguageService(host),
    languageServiceHost: host,
    project: {
      getProjectName: () => "/member-macros/tsconfig.json",
      getCompilerOptions: () => OPTIONS,
      getFileNames: () => [file],
      getCurrentDirectory: () => path.dirname(file),
      projectService: { logger: { info: vi.fn(), msg: vi.fn() } },
      markAsDirty: vi.fn(),
    },
    serverHost: {},
    config: {},
    session: {
      addProtocolHandler: (command: string, handler: typeof show) => {
        if (command === SHOW_TRANSFORMED_REQUEST) show = handler;
      },
    },
  } as unknown as ts.server.PluginCreateInfo);
  const { response } = show!({ arguments: { file } });
  const { transformed } = response as { transformed: string };
  expect(transformed).toContain("Kind<F, A>");
  expect(transformed).not.toMatch(LEFT);
});
