/**
 * Every instance that a package declares as a constant has an `@impl` tag
 * (PEP-073): a constant whose type annotation is a typeclass applied to one
 * type is either tagged, or one of the values below that are only ever passed.
 *
 * The constants are found through the checker: `Eq` is the declaration that the
 * annotation's name resolves to, imports and renames followed. A typeclass is
 * an interface with a `@typeclass` tag, or a generic one in a package's
 * `typeclasses` directory, where std's `Bounded` and `FlatMap` have no tag.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as ts from "typescript";
import { isJSDocTagAtLineStart } from "@typesugar/core";
import { beforeAll, describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..");

/** The constants with no tag on purpose, each by its declaration, and why. */
const PASSED_ONLY: Record<string, string> = {
  "packages/std/src/specialize/index.ts#stdFlatMapArray":
    "a second name for flatMapArray, to pass to specialize()",
  "packages/std/src/specialize/index.ts#stdFlatMapPromise":
    "a second name for flatMapPromise, to pass to specialize()",
  "packages/std/src/specialize/index.ts#stdFlatMapIterable":
    "a second name for flatMapIterable, to pass to specialize()",
  "packages/std/src/specialize/index.ts#stdFlatMapAsyncIterable":
    "a second name for flatMapAsyncIterable, to pass to specialize()",
  "packages/fp/src/data/writer.ts#LogWriterMonoid":
    "the Monoid<string[]> that LogWriter passes to Writer; std's monoidArray is the one for arrays",
  "packages/fp/src/laws/traverse.ts#idApplicative":
    "an Applicative<any> that the traverse laws pass; as an instance it would fit every type",
  "packages/graph/src/algorithms.ts#numberMonoid":
    "the default weight of shortest paths, passed; std's monoidNumber is the one for numbers",
};

const HOW =
  "An instance needs a tag to be used. Write /** @impl */ above the constant. If it is only ever " +
  "passed by hand, add it to PASSED_ONLY in tests/untagged-instances.test.ts, with the reason.";

/** A file that is only in this test: what has to be found, and what doesn't. */
const PROBE = "packages/std/src/untagged-probe.ts";
const PROBE_TEXT = `
import type { Eq as Same } from "./typeclasses/index.js";
import type { FlatMap } from "@typesugar/std";
interface P { n: number }
interface Eq<A> { a: A }
export const renamed: Same<P> = null!;
export const throughThePackage: FlatMap<P> = null!;
/** Prose that says @impl isn't a tag. */
export const prose: Same<P> = null!;
/** @impl */
export const tagged: Same<P> = null!;
/** @impl Same<P> */
export const longTagged: Same<P> = null!;
export const anotherEq: Eq<P> = { a: { n: 1 } };
export function inside() { const local: Same<P> = null!; return local; }
`;

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const at = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(at);
    return /\.tsx?$/.test(entry.name) && !/\.(test|d)\.tsx?$/.test(entry.name) ? [at] : [];
  });
}

/** Each package's exports by their source, so that an import is the declaration and not a copy in `dist`. */
function sourcePaths(packages: readonly string[]): Record<string, string[]> {
  const paths: Record<string, string[]> = {};
  for (const dir of packages) {
    const { name, exports = {} } = JSON.parse(
      fs.readFileSync(path.join(dir, "package.json"), "utf-8")
    );
    for (const key of Object.keys(exports)) {
      const entry = path.join(dir, "src", key);
      const file = [`${entry}.ts`, path.join(entry, "index.ts")].find((f) => fs.existsSync(f));
      if (file) paths[path.posix.join(name, key)] = [file];
    }
  }
  return paths;
}

interface Found {
  /** `<file>#<name>`. */
  id: string;
  type: string;
  tagged: boolean;
}

function instanceConstants(): Found[] {
  const packages = fs
    .readdirSync(path.join(root, "packages"))
    .map((name) => path.join(root, "packages", name))
    .filter((dir) => fs.existsSync(path.join(dir, "package.json")));
  const files = packages
    .map((dir) => path.join(dir, "src"))
    .filter((dir) => fs.existsSync(dir))
    .flatMap(sources);
  const probe = path.join(root, PROBE);
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
    paths: sourcePaths(packages),
  };
  const host = ts.createCompilerHost(options, true);
  const { fileExists, readFile, getSourceFile } = host;
  host.fileExists = (f) => f === probe || fileExists(f);
  host.readFile = (f) => (f === probe ? PROBE_TEXT : readFile(f));
  host.getSourceFile = (f, target, ...rest) =>
    f === probe
      ? ts.createSourceFile(f, PROBE_TEXT, target, true)
      : getSourceFile(f, target, ...rest);
  const program = ts.createProgram([...files, probe], options, host);
  const checker = program.getTypeChecker();

  const hasTag = (node: ts.Node, name: string) =>
    ts.getJSDocTags(node).some((tag) => tag.tagName.text === name && isJSDocTagAtLineStart(tag));
  const isTypeclass = (symbol: ts.Symbol | undefined): boolean =>
    !!symbol?.declarations?.some(
      (d) =>
        ts.isInterfaceDeclaration(d) &&
        (hasTag(d, "typeclass") ||
          (!!d.typeParameters?.length &&
            /\/packages\/[^/]+\/src\/typeclasses\//.test(d.getSourceFile().fileName)))
    );
  /** `Eq<Point>`: a typeclass, or an alias for one, applied to one type, which is what the engine reads. */
  const isInstanceType = (node: ts.TypeNode): boolean => {
    if (!ts.isTypeReferenceNode(node) || node.typeArguments?.length !== 1) return false;
    if (isTypeclass(checker.getTypeFromTypeNode(node).symbol)) return true;
    const symbol = checker.getSymbolAtLocation(node.typeName);
    return isTypeclass(
      symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
    );
  };

  const found: Found[] = [];
  for (const file of [...files, probe]) {
    // Not in functions: a constant there is a value that the function returns.
    const visit = (statement: ts.Node): void => {
      if (ts.isModuleDeclaration(statement) && statement.body)
        ts.forEachChild(statement.body, visit);
      if (!ts.isVariableStatement(statement)) return;
      for (const { name, type } of statement.declarationList.declarations) {
        if (!ts.isIdentifier(name) || !type || !isInstanceType(type)) continue;
        found.push({
          id: `${path.relative(root, file).split(path.sep).join("/")}#${name.text}`,
          type: type.getText(),
          tagged: hasTag(statement, "impl"),
        });
      }
    };
    ts.forEachChild(program.getSourceFile(file)!, visit);
  }
  return found;
}

describe("the instances that typesugar's packages declare", () => {
  let all: Found[];
  let ours: Found[];
  beforeAll(() => {
    all = instanceConstants();
    ours = all.filter(({ id }) => !id.startsWith(`${PROBE}#`));
  }, 120_000);

  it("have an @impl tag, or a reason to have none", () => {
    const missing = ours
      .filter(({ id, tagged }) => !tagged && !Object.hasOwn(PASSED_ONLY, id))
      .map(({ id, type }) => `${id}: ${type}`);
    expect(missing, HOW).toEqual([]);
  });

  it("are untagged where PASSED_ONLY says so", () => {
    const untagged = new Set(ours.filter(({ tagged }) => !tagged).map(({ id }) => id));
    const stale = Object.keys(PASSED_ONLY).filter((id) => !untagged.has(id));
    expect(stale, "Tagged by now, renamed or gone: take it out of PASSED_ONLY").toEqual([]);
  });

  it("are found by what the annotation names, under any name", () => {
    const probed = all.filter(({ id }) => id.startsWith(`${PROBE}#`));
    const names = (tagged: boolean) =>
      probed.filter((f) => f.tagged === tagged).map(({ id }) => id.split("#")[1]);
    expect(names(false)).toEqual(["renamed", "throughThePackage", "prose"]);
    expect(names(true)).toEqual(["tagged", "longTagged"]);
    expect(ours.filter(({ tagged }) => tagged).length).toBeGreaterThan(80);
  });
});
