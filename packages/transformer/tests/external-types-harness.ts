/**
 * Shared harness for tests that transform a small multi-file program that
 * uses a type the program doesn't own: `@types/geojson` (a trimmed copy of
 * 7946.0.14, the version the Turf case study uses), served as a virtual
 * `node_modules/@types/geojson`. The virtual root sits inside this package, so
 * `typesugar` and `@typesugar/*` resolve to the workspace's real packages.
 *
 * - {@link transformAll} builds ONE program over all files and transforms
 *   each of them, as a build does.
 * - {@link typecheck} type-checks the transformed files together.
 * - {@link run} executes the transformed modules (CommonJS, in memory).
 * - {@link saidIn}, {@link mainOf} and {@link ran} are for a program that is about its `main.ts`.
 * - {@link emitDeclarations} emits the `.d.ts` files of the ORIGINAL sources,
 *   as tsc and tsup's dts step do for a typesugar project (their declaration
 *   emit reads the checker's types of the unexpanded source).
 */
import * as ts from "typescript";
import { expect } from "vitest";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as std from "@typesugar/std";
import { registerProgramHost } from "@typesugar/core";
import { transformCode } from "@typesugar/transformer-core";
// Registers the built-in macros (summon, implicit, @derive, ...).
import "@typesugar/macros";
import { writeProgramCalls } from "../src/program-texts.js";
import { createSharedSourceFile } from "../src/virtual-host.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.join(here, "__external_types_virtual__");

/** `@types/geojson` 7946.0.14 (MIT), declarations only, comments removed. */
export const GEOJSON = `export type GeoJsonGeometryTypes = Geometry["type"];
export type GeoJsonTypes = GeoJSON["type"];
export type BBox = [number, number, number, number] | [number, number, number, number, number, number];
export type Position = number[];
export interface GeoJsonObject { type: GeoJsonTypes; bbox?: BBox | undefined; }
export type GeoJSON = Geometry | Feature | FeatureCollection;
export type Geometry = Point | MultiPoint | LineString | MultiLineString | Polygon | MultiPolygon | GeometryCollection;
export type GeometryObject = Geometry;
export interface Point extends GeoJsonObject { type: "Point"; coordinates: Position; }
export interface MultiPoint extends GeoJsonObject { type: "MultiPoint"; coordinates: Position[]; }
export interface LineString extends GeoJsonObject { type: "LineString"; coordinates: Position[]; }
export interface MultiLineString extends GeoJsonObject { type: "MultiLineString"; coordinates: Position[][]; }
export interface Polygon extends GeoJsonObject { type: "Polygon"; coordinates: Position[][]; }
export interface MultiPolygon extends GeoJsonObject { type: "MultiPolygon"; coordinates: Position[][][]; }
export interface GeometryCollection<G extends Geometry = Geometry> extends GeoJsonObject {
  type: "GeometryCollection";
  geometries: G[];
}
export type GeoJsonProperties = { [name: string]: any } | null;
export interface Feature<G extends Geometry | null = Geometry, P = GeoJsonProperties> extends GeoJsonObject {
  type: "Feature";
  geometry: G;
  id?: string | number | undefined;
  properties: P;
}
export interface FeatureCollection<G extends Geometry | null = Geometry, P = GeoJsonProperties> extends GeoJsonObject {
  type: "FeatureCollection";
  features: Array<Feature<G, P>>;
}
`;

export type Files = Record<string, string>;

export interface Transformed {
  code: Files;
  /** `severity: message` per file. */
  diagnostics: Record<string, string[]>;
  /** Per file: each diagnostic with the 1-based line and the source text it spans. */
  located: Record<
    string,
    Array<{ severity: string; message: string; help: string; line: number; text: string }>
  >;
}

const compilerOptions: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  noEmit: true,
  skipLibCheck: true,
};

export function createProgram(
  files: Files,
  options: ts.CompilerOptions = compilerOptions
): ts.Program {
  const byAbs: Files = {
    [path.join(ROOT, "node_modules/@types/geojson/index.d.ts")]: GEOJSON,
    [path.join(ROOT, "node_modules/@types/geojson/package.json")]:
      `{"name":"@types/geojson","version":"7946.0.14","types":"index.d.ts"}`,
  };
  for (const [k, v] of Object.entries(files)) byAbs[path.join(ROOT, k)] = v;
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (f, languageVersion) => {
    const text = byAbs[f] ?? ts.sys.readFile(f);
    return text === undefined
      ? undefined
      : createSharedSourceFile(f, text, languageVersion, options);
  };
  host.fileExists = (f) => byAbs[f] !== undefined || ts.sys.fileExists(f);
  host.readFile = (f) => byAbs[f] ?? ts.sys.readFile(f);
  host.directoryExists = (d) =>
    Object.keys(byAbs).some((k) => k.startsWith(d + path.sep)) || ts.sys.directoryExists(d);
  const program = ts.createProgram(
    Object.keys(files).map((f) => path.join(ROOT, f)),
    options,
    host
  );
  registerProgramHost(program, host); // It has the package.json files of `files`.
  return program;
}

/**
 * Build ONE program over all files and transform each of them (or only the
 * files named in `only`: a `.d.ts` stands for a published package and is not
 * transformed). `options` are added to the harness's compiler options.
 */
export function transformAll(
  files: Files,
  only?: string[],
  options: ts.CompilerOptions = {}
): Transformed {
  const texts = { ...files };
  const makeProgram = () => createProgram(texts, { ...compilerOptions, ...options });
  const { program, rewrites } = writeProgramCalls(
    makeProgram(),
    (fileName) => path.relative(ROOT, fileName),
    new Map(),
    (found) => {
      for (const [f, { source }] of found) texts[f] = source;
      return makeProgram();
    }
  );
  const out: Transformed = { code: {}, diagnostics: {}, located: {} };
  for (const f of only ?? Object.keys(files)) {
    const r = transformCode(texts[f], { fileName: path.join(ROOT, f), program });
    const asWritten = (at: number): number => rewrites.get(f)?.mapper.toOriginal(at) ?? at;
    out.code[f] = r.code;
    const ds = r.diagnostics ?? [];
    out.diagnostics[f] = ds.map((d) => `${String(d.severity)}: ${d.message}`);
    out.located[f] = ds.map((d) => ({
      severity: String(d.severity),
      message: d.message,
      help: d.data?.help ?? "",
      line: files[f].slice(0, asWritten(d.start)).split("\n").length,
      text: files[f].slice(asWritten(d.start), asWritten(d.start + d.length)),
    }));
  }
  return out;
}

/** Errors in the transform's diagnostics, per file (files without any omitted). */
export function transformErrors(t: Transformed): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [f, ds] of Object.entries(t.diagnostics)) {
    const errs = ds.filter((d) => d.startsWith("error"));
    if (errs.length > 0) out[f] = errs;
  }
  return out;
}

/** Type-check the transformed files as one program: `file: message` per error. */
export function typecheck(code: Files, options: ts.CompilerOptions = {}): string[] {
  const program = createProgram(code, { ...compilerOptions, ...options });
  const out: string[] = [];
  for (const f of Object.keys(code)) {
    const sf = program.getSourceFile(path.join(ROOT, f))!;
    for (const d of [
      ...program.getSyntacticDiagnostics(sf),
      ...program.getSemanticDiagnostics(sf),
    ]) {
      out.push(`${f}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
    }
  }
  return out;
}

/** The `.d.ts` that declaration emit writes for each of `files` (keyed `x.d.ts`). */
export function emitDeclarations(files: Files): Files {
  const program = createProgram(files, {
    ...compilerOptions,
    noEmit: false,
    declaration: true,
    emitDeclarationOnly: true,
  });
  const out: Files = {};
  program.emit(undefined, (name, text) => {
    out[path.relative(ROOT, name)] = text;
  });
  return out;
}

/**
 * Execute transformed modules. Relative imports resolve within `code`, and
 * `packages` gives the packages the output may import at run time. Anything
 * else resolves to an empty module, so a stray runtime import of a compile-time
 * package shows up as `undefined` rather than crashing the loader.
 */
export function run(
  code: Files,
  entry: string,
  packages: Record<string, object> = {}
): Record<string, any> {
  const cache = new Map<string, { exports: Record<string, any> }>();
  const load = (name: string): Record<string, any> => {
    const hit = cache.get(name);
    if (hit) return hit.exports;
    const js = ts.transpileModule(code[name], {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const mod = { exports: {} as Record<string, any> };
    cache.set(name, mod);
    const req = (spec: string) => {
      if (spec.startsWith("./")) {
        const key = spec.slice(2).replace(/\.(js|ts)$/, "") + ".ts";
        if (code[key] === undefined) throw new Error(`test loader: no module ${spec}`);
        return load(key);
      }
      return packages[spec] ?? {};
    };
    new Function("module", "exports", "require", js)(mod, mod.exports, req);
    return mod.exports;
  };
  return load(entry);
}

/** The messages of `main.ts`, each with its severity. `only` as in {@link transformAll}. */
export const saidIn = (files: Files, only?: string[]): string[] =>
  transformAll(files, only).diagnostics["main.ts"];

/** What `main.ts` becomes, and its messages as one text. */
export function mainOf(files: Files): { code: string; said: string } {
  const { code, diagnostics } = transformAll(files);
  return { code: code["main.ts"], said: diagnostics["main.ts"].join("\n") };
}

/** The exports of `main.ts`, which has to expand without a message and to type-check after it. */
export function ran(
  files: Files,
  packages: Record<string, object> = { "@typesugar/std": std }
): Record<string, any> {
  const { code, diagnostics } = transformAll(files);
  expect(diagnostics["main.ts"]).toEqual([]);
  expect(typecheck(code)).toEqual([]);
  return run(code, "main.ts", packages);
}

/** The value of an `Eq` that nothing tells apart. */
export const ALWAYS_EQUAL = "{ equals: () => true, notEquals: () => false }";
