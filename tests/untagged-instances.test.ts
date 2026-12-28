/**
 * Every constant of our packages that the engine takes for an instance by its
 * annotation has an `@impl` tag (PEP-073), or is listed here with a reason.
 *
 * The engine's own scanner finds them, so a constant can't be missed for where
 * its typeclass is declared or how that is documented. The scanner takes any
 * `Name<T>` for a typeclass; the types of ours that aren't one are listed too,
 * by declaration, and those of libraries (`ReadonlySet<string>`) are left out.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import * as ts from "typescript";
import { isJSDocTagAtLineStart, parseTypeInstantiation } from "@typesugar/core";
import {
  InstanceScanner,
  resolveTypeclassNameAt,
  tagAgreement,
  type TagAgreement,
} from "@typesugar/macros";
import { TransformationPipeline } from "@typesugar/transformer";
import { beforeAll, describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..");

type Reasons = Record<string, string>;
const each = (file: string, names: string, reason: string): Reasons =>
  Object.fromEntries(names.split(" ").map((name) => [`${file}#${name}`, reason]));

/** Constants with no tag on purpose: nothing should use them unless they are passed. */
const PASSED_ONLY: Reasons = {
  ...each(
    "packages/std/src/specialize/index.ts",
    "stdFlatMapArray stdFlatMapPromise stdFlatMapIterable stdFlatMapAsyncIterable",
    "second names for flatMapArray and the others, to pass to a generic function"
  ),
  "packages/fp/src/data/writer.ts#LogWriterMonoid":
    "the Monoid<string[]> that LogWriter passes to Writer; std's monoidArray is the one for arrays",
  "packages/fp/src/laws/traverse.ts#idApplicative":
    "an Applicative<any> that the traverse laws pass; as an instance it would fit every type",
  "packages/graph/src/algorithms.ts#numberMonoid":
    "the default weight of shortest paths, passed; std's monoidNumber is the one for numbers",
  // Not exported: what the companions `Get.string`, `Put.string` and `Meta.string` hold.
  ...["get", "put", "meta"]
    .map((kind) =>
      each(
        "packages/sql/src/typeclasses.ts",
        "String Number Int Bigint Boolean Date DateOnly Uuid Json Buffer"
          .split(" ")
          .map((type) => `_${kind}${type}`)
          .join(" "),
        "private to the file, which passes them to its companion objects"
      )
    )
    .reduce((all, some) => ({ ...all, ...some })),
};

/** Types of ours with one type argument that aren't typeclasses. */
const NOT_TYPECLASSES: Reasons = {
  "packages/fp/src/data/list.ts#List": "data",
  "packages/fp/src/data/option.ts#Option": "data",
  "packages/fp/src/internal/combine-many.ts#Combine": "a function",
  "packages/parser/src/types.ts#Parser": "a parser",
};

/** The same, for those that only the built packages have constants of. */
const NOT_TYPECLASSES_IN_BUILDS: Reasons = {
  "math#CurrencyDef": "a currency",
  "std#SyntaxLabel": "a label: `let:`",
};

/** `packages/std/src/typeclasses/index.ts#Eq` as `std#Eq`. */
const inBuild = (id: string): string => id.replace(/^packages\/([^/]+)\/.*#/, "$1#");

const HOW =
  "An instance needs a tag to be used. Write /** @impl */ above the constant. In " +
  "tests/untagged-instances.test.ts, give the reason in PASSED_ONLY if it is only ever passed by " +
  "hand, or in NOT_TYPECLASSES if its type isn't a typeclass.";

/** A file that is only in this test: what has to be found, and what doesn't. */
const PROBE = "packages/std/src/untagged-probe.ts";
const PROBE_TEXT = `
import type { Eq as Same } from "./typeclasses/index.js";
interface P { n: number }
interface Plain<A> { a: A }
export const renamed: Same<P> = null!;
export const ofAnyInterface: Plain<P> = null!;
const notExported: Same<P> = null!;
/** Prose that says @impl isn't a tag. */
export const prose: Same<P> = null!;
/** @impl */
export const tagged: Same<P> = null!;
/** @impl Same<P> */
export const longTagged: Same<P> = null!;
export const ofALibraryType: ReadonlySet<P> = null!;
export function inside() { const local: Same<P> = null!; return local; }
`;

function sourcesIn(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const at = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sourcesIn(at);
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
  name: string;
  /** The typeclass and its arguments: `Normed`, and `number[], number`. */
  typeclass: string;
  argument: string;
  /** Whether a file that has {@link imports} can write the argument. */
  nameable: boolean;
  /** Whether it can be read off the constant, `Eq<…>`: not off one typed `IterableFlatMap`. */
  readable: boolean;
  /** The typeclass's declaration, as `<file>#<name>`. */
  declared: string;
  tagged: boolean;
  /** The typeclass, and the arguments that a package exports, as `import type { … }` lines. */
  imports: string[];
  /** The typeclass's name in those: sql exports its older `Meta` as `LegacyMeta`. */
  importedAs: string;
}

interface Sources {
  program: ts.Program;
  /** The packages' source files, and {@link PROBE}. */
  files: string[];
}

function sourceProgram(): Sources {
  const packages = fs
    .readdirSync(path.join(root, "packages"))
    .map((name) => path.join(root, "packages", name))
    .filter((dir) => fs.existsSync(path.join(dir, "package.json")));
  const files = packages
    .map((dir) => path.join(dir, "src"))
    .filter((dir) => fs.existsSync(dir))
    .flatMap(sourcesIn);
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
  return {
    program: ts.createProgram([...files, probe], options, host),
    files: [...files, probe],
  };
}

const relative = (file: string) => path.relative(root, file).split(path.sep).join("/");

/** Every tag that names its instance (`@impl Eq<Point>`), and whether that is the type beside it. */
function longTags({ program, files }: Sources): { id: string; answer: TagAgreement }[] {
  const checker = program.getTypeChecker();
  return files.flatMap((file) =>
    program.getSourceFile(file)!.statements.flatMap((statement) => {
      const tag = ts
        .getJSDocTags(statement)
        .find((t) => t.tagName.text === "impl" && isJSDocTagAtLineStart(t));
      const text = tag && ts.getTextOfJSDocComment(tag.comment)?.trim();
      const said = text && parseTypeInstantiation(text);
      if (!said || !ts.isVariableStatement(statement)) return [];
      const [declaration] = statement.declarationList.declarations;
      const typeclass = resolveTypeclassNameAt(checker, said.base, statement, program);
      if (!typeclass) return [];
      const type = checker.getTypeAtLocation(declaration);
      const answer = tagAgreement(program, text, typeclass, type, declaration);
      return [{ id: `${relative(file)}#${declaration.name.getText()}: ${text}`, answer }];
    })
  );
}

/** Whether an annotation's argument is a namespace's type: `Eq<BigDecimal.BigDecimal>`. */
function isQualified(annotation: ts.TypeNode): boolean {
  const argument = ts.isTypeReferenceNode(annotation) && annotation.typeArguments?.[0];
  return !!argument && ts.isTypeReferenceNode(argument) && ts.isQualifiedName(argument.typeName);
}

function instanceConstants({ program, files }: Sources): Found[] {
  const checker = program.getTypeChecker();
  const scanner = new InstanceScanner();
  /** The name that the package `dir` exports `is` under. */
  const exportedName = (dir: string, is: (symbol: ts.Symbol) => boolean): string | undefined => {
    const index = program.getSourceFile(path.join(root, "packages", dir, "src/index.ts"));
    const module = index && checker.getSymbolAtLocation(index);
    return (module ? checker.getExportsOfModule(module) : []).find((e) =>
      is(e.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(e) : e)
    )?.name;
  };

  return files.flatMap((file) =>
    scanner
      .scanLocalFile(checker, program.getSourceFile(file)!, program)
      .flatMap(({ typeclass, typeclassName, forTypeString, exportName, origin }) => {
        const typeclassFile = typeclass?.declarations?.[0]?.getSourceFile();
        const annotated = origin && ts.isVariableDeclaration(origin) && origin.type;
        if (
          !annotated ||
          !typeclassFile ||
          !/^packages\/[^/]+\/src\//.test(relative(typeclassFile.fileName))
        ) {
          return [];
        }
        const [from, home] = [file, typeclassFile.fileName].map((f) => relative(f).split("/")[1]);
        const importedAs = exportedName(home, (symbol) => symbol === typeclass) ?? typeclassName;
        const written = ts.isTypeReferenceNode(annotated) ? (annotated.typeArguments ?? []) : [];
        const args = [forTypeString, ...written.slice(1).map((node) => node.getText())];
        const imported = args.flatMap((arg) => {
          const [name] = arg.split("<");
          // fp has instances for type-system's `ArrayF`.
          const owner = [from, "type-system"].find((dir) =>
            exportedName(dir, (symbol) => symbol.name === name)
          );
          return owner ? [`import type { ${name} } from "@typesugar/${owner}";`] : [];
        });
        return {
          id: `${relative(file)}#${exportName}`,
          name: exportName,
          typeclass: typeclassName,
          argument: args.join(", "),
          // Not the tag type of a do-notation instance, which isn't exported, nor a
          // type of a library's namespace: `BigDecimal.BigDecimal`.
          nameable: !forTypeString.startsWith("_") && !isQualified(annotated),
          readable: ts.isTypeReferenceNode(annotated) && annotated.typeArguments !== undefined,
          declared: `${relative(typeclassFile.fileName)}#${typeclassName}`,
          tagged: ts
            .getJSDocTags(origin)
            .some((tag) => tag.tagName.text === "impl" && isJSDocTagAtLineStart(tag)),
          importedAs,
          imports: [`import type { ${importedAs} } from "@typesugar/${home}";`, ...imported],
        };
      })
  );
}

/** What `summon` gives for each constant's type in a project that has `pkg` installed as it is built. */
function summoned(pkg: string, constants: readonly Found[]) {
  // What the file can't name is read off the constant. `summon` doesn't find the instances of
  // sql, fp and validate by a type written that way, so the others are named.
  const type = ({ name, importedAs, argument, nameable }: Found) =>
    nameable
      ? `${importedAs}<${argument}>`
      : `${importedAs}<typeof import("${pkg}").${name} extends ${importedAs}<infer F> ? F : never>`;
  const text = [
    `import { summon } from "typesugar";`,
    `import "${pkg}";`,
    ...new Set(constants.flatMap(({ imports }) => imports)),
    ...constants.map((c, i) => `export const got${i} = summon<${type(c)}>();`),
  ].join("\n");
  const file = path.join(root, "tests/__summon.ts");
  const { code, diagnostics } = new TransformationPipeline(
    {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      skipLibCheck: true,
      types: ["node"], // sql has an instance for Buffer
    },
    [file],
    {
      readFile: (f: string) => (f === file ? text : ts.sys.readFile(f)),
      fileExists: (f: string) => f === file || ts.sys.fileExists(f),
    }
  ).transform(file);
  return {
    errors: [...new Set(diagnostics.map((d) => d.message))],
    found: Object.fromEntries(
      constants.map(({ name }, i) => [name, new RegExp(`got${i} = (\\w+);`).exec(code)?.[1]])
    ),
  };
}

/** An entry point of a package as it is built: what a project that installs it reads. */
interface Entry {
  /** `@typesugar/std/syntax/do`. */
  module: string;
  file: string;
}

function builtEntries(): Entry[] {
  return fs.readdirSync(path.join(root, "packages")).flatMap((dir) => {
    const json = path.join(root, "packages", dir, "package.json");
    if (!fs.existsSync(json)) return [];
    const { name, exports = {} } = JSON.parse(fs.readFileSync(json, "utf-8"));
    type Conditions = { types?: string; import?: { types?: string } };
    return Object.entries<Conditions>(exports).flatMap(([key, entry]) => {
      const types = entry.types ?? entry.import?.types;
      return types?.endsWith("ts")
        ? [{ module: path.posix.join(name, key), file: path.join(path.dirname(json), types) }]
        : [];
    });
  });
}

interface BuiltInstance {
  /** `std#eqString`: a bundled `.d.ts` doesn't say which source file it comes from. */
  id: string;
  argument: string;
  /** `std#Eq`. */
  typeclass: string;
  tagged: boolean;
}

/**
 * The instances that the built packages export. Their `.d.ts` has a type for
 * the constants that no source annotates as well, and the members of exported
 * namespaces, neither of which {@link instanceConstants} sees.
 */
function instancesInBuilds(entries: readonly Entry[]): BuiltInstance[] {
  const program = ts.createProgram(
    entries.map(({ file }) => file),
    {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      types: ["node"],
    }
  );
  const checker = program.getTypeChecker();
  const scanner = new InstanceScanner();
  const ownPackage = (file: string): string | undefined =>
    /^packages\/([^/]+)\/dist\//.exec(path.relative(root, file).split(path.sep).join("/"))?.[1];
  const found: BuiltInstance[] = [];
  for (const { file } of entries) {
    const module = checker.getSymbolAtLocation(program.getSourceFile(file)!);
    if (!module) continue; // a module that exports nothing
    for (const instance of scanner.scanModule(checker, module, file, program)) {
      const { typeclass, typeclassName, exportName, origin } = instance;
      const declared = typeclass?.declarations?.[0]?.getSourceFile().fileName;
      const [home, from] = [declared, origin?.getSourceFile().fileName].map((f) =>
        f === undefined ? undefined : ownPackage(f)
      );
      if (!origin || !home || !from) continue;
      found.push({
        id: `${from}#${exportName}`,
        argument: instance.forTypeString,
        typeclass: `${home}#${typeclassName}`,
        tagged: ts
          .getJSDocTags(origin)
          .some((tag) => tag.tagName.text === "impl" && isJSDocTagAtLineStart(tag)),
      });
    }
  }
  return found;
}

describe("the instances that typesugar's packages declare", () => {
  let all: Found[];
  let ours: Found[];
  let sources: Sources;
  beforeAll(() => {
    sources = sourceProgram();
    all = instanceConstants(sources);
    ours = all.filter(
      ({ id, declared }) => !id.startsWith(`${PROBE}#`) && !Object.hasOwn(NOT_TYPECLASSES, declared)
    );
  }, 120_000);

  it("have an @impl tag, or a reason to have none", () => {
    const missing = ours
      .filter(({ id, tagged }) => !tagged && !(id in PASSED_ONLY))
      .map(({ id, typeclass, argument }) => `${id}: ${typeclass}<${argument}>`);
    expect(missing, HOW).toEqual([]);
  });

  it("are untagged where PASSED_ONLY says so", () => {
    const untagged = new Set(ours.filter(({ tagged }) => !tagged).map(({ id }) => id));
    const stale = Object.keys(PASSED_ONLY).filter((id) => !untagged.has(id));
    expect(stale, "Tagged by now, renamed or gone: take it out of PASSED_ONLY").toEqual([]);
    const types = new Set(all.map(({ declared }) => declared));
    expect(Object.keys(NOT_TYPECLASSES).filter((type) => !types.has(type))).toEqual([]);
  });

  it("are what the tag says, where it names one (TS9012)", () => {
    const tags = longTags(sources);
    expect(tags.length).toBeGreaterThan(50);
    const wrong = tags.filter(({ answer }) => answer === "differs" || answer === "unknown");
    expect(wrong).toEqual([]);
  });

  it("have it in the packages as they are built, too", () => {
    const built = instancesInBuilds(builtEntries());
    const passedOnly = new Set(Object.keys(PASSED_ONLY).map(inBuild));
    const notTypeclasses = new Set([
      ...Object.keys(NOT_TYPECLASSES).map(inBuild),
      ...Object.keys(NOT_TYPECLASSES_IN_BUILDS),
    ]);
    const typeclasses = built.filter(({ typeclass }) => !notTypeclasses.has(typeclass));
    expect(typeclasses.length).toBeGreaterThan(100);
    const missing = typeclasses.filter(({ id, tagged }) => !tagged && !passedOnly.has(id));
    expect(new Set(missing.map(({ id, argument }) => `${id}: ${argument}`)), HOW).toEqual(
      new Set()
    );
    const types = new Set(built.map(({ typeclass }) => typeclass));
    expect(Object.keys(NOT_TYPECLASSES_IN_BUILDS).filter((type) => !types.has(type))).toEqual([]);
  });

  it("are found by the engine's rule", () => {
    const probed = all.filter(({ id }) => id.startsWith(`${PROBE}#`));
    const names = (tagged: boolean) =>
      probed.filter((f) => f.tagged === tagged).map(({ name }) => name);
    expect(names(false)).toEqual(["renamed", "ofAnyInterface", "notExported", "prose"]);
    expect(names(true)).toEqual(["tagged", "longTagged"]);
  });

  /** Two for one type, which `summon` refuses to choose from. The file imports the one it means by name. */
  const TWO_FOR_ONE_TYPE: Record<string, string[]> = {
    sql: [
      "string: stringMeta, uuidMeta",
      "number: intMeta, numberMeta",
      "Date: dateMeta, dateOnlyMeta",
    ],
  };

  /** Each package that exports tagged constants, and how many there are at least. */
  const SUMMONED: [pkg: string, atLeast: number][] = [
    ["std", 69],
    ["sql", 10],
    ["effect", 21],
    ["fp", 5],
    ["math", 6],
    ["validate", 1],
    ["collections", 1],
  ];

  it("are checked against summon for each package that exports some", () => {
    const exported = new Set(instancesInBuilds(builtEntries()).map(({ id }) => id));
    const packages = ours
      .filter(({ id, tagged }) => tagged && exported.has(inBuild(id)))
      .map(({ id }) => id.split("/")[1]);
    expect([...new Set(packages)].sort()).toEqual(SUMMONED.map(([pkg]) => pkg).sort());
  });

  it.each(SUMMONED)(
    "are what summon gives for their type, from %s as it is built",
    (pkg, atLeast) => {
      // Some of fp's aren't exported (`arrayMonad`), so no project can have them, and one whose
      // type can neither be written nor read can't be asked for.
      const entry = builtEntries().filter(({ module }) => module === `@typesugar/${pkg}`);
      const exported = new Set(instancesInBuilds(entry).map(({ id }) => id));
      const tagged = ours.filter(
        (f) =>
          f.tagged &&
          (f.nameable || f.readable) &&
          f.id.startsWith(`packages/${pkg}/src/`) &&
          exported.has(inBuild(f.id))
      );
      expect(tagged.length).toBeGreaterThanOrEqual(atLeast);
      const { errors, found } = summoned(`@typesugar/${pkg}`, tagged);
      const twice = TWO_FOR_ONE_TYPE[pkg] ?? [];
      expect(errors).toEqual(
        twice.map((two) => {
          const [type, names] = two.split(": ");
          const both = names.split(", ").map((name) => `${name} \\("@typesugar/${pkg}"\\)`);
          return expect.stringMatching(
            `\\[TS9052\\] .*\n.*${both.join(" and ")} are both for ${type}`
          );
        })
      );
      const ambiguous = twice.flatMap((two) => two.split(": ")[1].split(", "));
      expect(found).toEqual(
        Object.fromEntries(
          tagged.map(({ name }) => [name, ambiguous.includes(name) ? undefined : name])
        )
      );
    }
  );
});
