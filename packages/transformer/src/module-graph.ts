/**
 * What a file of a program says about others: the modules it names, and what it
 * declares for files that don't import it. Read by both hosts that expand a file
 * again when one it rests on has changed (`pipeline.ts`, `cross-file-emit.ts`).
 */

import * as ts from "typescript";
import {
  addToList,
  collectedFrom,
  fileImported,
  modulesDeclaredIn,
  modulesNamedIn,
  resolveModuleInProgram,
} from "@typesugar/core";
import { isAlsoGlobal } from "./project-checker/lazy-file.js";
import { isInstalled } from "./result-record.js";

const specifiersIn = new WeakMap<ts.SourceFile, readonly ts.StringLiteralLike[]>();

/**
 * The module specifiers in `file`: of `import`s and `export ... from`, and of
 * `import x = require()`, `import()` types and calls and `require()` calls anywhere.
 */
export function moduleSpecifiersIn(file: ts.SourceFile): readonly ts.StringLiteralLike[] {
  const known = specifiersIn.get(file);
  if (known) return known;
  const found: ts.StringLiteralLike[] = [];
  const isJs = /\.[cm]?jsx?$/.test(file.fileName);
  // Explicit stack, not recursion: a deeply nested expression (e.g. a
  // 10k-term `1 + 1 + ...` chain) would overflow the call stack.
  const stack: ts.Node[] = [file];
  while (stack.length > 0) {
    const node = stack.pop()!;
    const specifier = specifierOf(node);
    if (specifier && ts.isStringLiteralLike(specifier)) found.push(specifier);
    const children: ts.Node[] = [];
    ts.forEachChild(node, (child) => {
      children.push(child);
    });
    // In JavaScript the types are in the comments: `@type {import("./t").T}`, `@import`.
    if (isJs) children.push(...((node as { jsDoc?: readonly ts.JSDoc[] }).jsDoc ?? []));
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  specifiersIn.set(file, found);
  return found;
}

function specifierOf(node: ts.Node): ts.Node | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isJSDocImportTag(node)) {
    return node.moduleSpecifier;
  }
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (ts.isImportTypeNode(node)) {
    return ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined;
  }
  const isImport =
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === "require"));
  return isImport ? node.arguments[0] : undefined;
}

/**
 * The module that TypeScript imports for the JSX in `file`, unwritten: `react/jsx-runtime`.
 * Undefined for a file without, or one whose JSX calls a function that is in scope.
 */
export function jsxRuntimeOf(file: ts.SourceFile, options: ts.CompilerOptions): string | undefined {
  const { jsx, jsxImportSource } = options;
  if (jsx === undefined || !/\.(?:[jt]sx|[cm]?js)$/.test(file.fileName)) return undefined;
  // A comment at the top of the file names another one.
  const top = file.text.slice(0, file.statements[0]?.getStart(file) ?? file.text.length);
  const [, own] = /@jsxImportSource\s+(\S+)/i.exec(top) ?? [];
  const [, runtime] = /@jsxRuntime\s+(\S+)/i.exec(top) ?? [];
  const isDev = jsx === ts.JsxEmit.ReactJSXDev;
  const isAutomatic =
    isDev || jsx === ts.JsxEmit.ReactJSX || !!(own ?? jsxImportSource) || runtime === "automatic";
  if (!isAutomatic || runtime === "classic") return undefined;
  return `${own ?? jsxImportSource ?? "react"}/${isDev ? "jsx-dev-runtime" : "jsx-runtime"}`;
}

/** Does `file` declare something for files that don't import it: globals, or a part of another module? */
export function declaresForOthers(file: ts.SourceFile): boolean {
  // `declare global` and `declare module`: a program lists them, for the files it has.
  const { moduleAugmentations = file.statements.filter(isAugmentation) } = collectedFrom(file);
  // An empty file, as an editor makes a new one, is a script that declares nothing. Its text says so
  // without parsing it.
  const isDeclaring = isScript(file) && /\S/.test(file.text);
  return isDeclaring || moduleAugmentations.length > 0 || isAlsoGlobal(file);
}

function isScript(file: ts.SourceFile): boolean {
  // The types leave out the mark of a CommonJS file.
  const { commonJsModuleIndicator } = file as { commonJsModuleIndicator?: ts.Node } & ts.SourceFile;
  return !ts.isExternalModule(file) && !commonJsModuleIndicator && !file.fileName.endsWith(".json");
}

const isAugmentation = (s: ts.Statement): boolean =>
  ts.isModuleDeclaration(s) &&
  (ts.isStringLiteral(s.name) || (s.flags & ts.NodeFlags.GlobalAugmentation) !== 0);

/**
 * The files that `file` names as `import("…")` anywhere, in a comment too, as an instance does that
 * is tagged `@impl import("./show.js").Show<Dot>`. To TypeScript, that file doesn't import them.
 * An example in prose counts: at worst a file is expanded again that didn't need it. None for a
 * file of an installed package.
 */
function namedInComments(program: ts.Program, file: ts.SourceFile): readonly ts.SourceFile[] {
  if (isInstalled(file.fileName)) return [];
  return [...modulesNamedIn(file)].flatMap(
    (name) => resolveModuleInProgram(program, name, file) ?? []
  );
}

/**
 * The project's files that every file of `program` may rest on: those that
 * declare something for others, and what these import, directly or not.
 */
export function filesForAll(program: ts.Program): ReadonlySet<ts.SourceFile> {
  const graph = moduleGraphOf(program);
  const found = new Set(
    program
      .getSourceFiles()
      .filter(
        (f) =>
          !isInstalled(f.fileName) && !program.isSourceFileDefaultLibrary(f) && declaresForOthers(f)
      )
  );
  // A set takes in what is added while it is walked.
  for (const file of found) {
    for (const to of graph.directlyBehind(file)) if (!isInstalled(to.fileName)) found.add(to);
  }
  return found;
}

/** What the types of a program leave out. */
type ProgramWithReferences = ts.Program & {
  forEachResolvedTypeReferenceDirective(
    each: (to: ts.ResolvedTypeReferenceDirectiveWithFailedLookupLocations) => void,
    file: ts.SourceFile
  ): void;
};

const graphs = new WeakMap<ts.Program, ModuleGraph>();

/** The graph of `program`. It is found from what the program resolved, without a checker. */
export function moduleGraphOf(program: ts.Program): ModuleGraph {
  let graph = graphs.get(program);
  if (!graph) graphs.set(program, (graph = new ModuleGraph(program as ProgramWithReferences)));
  return graph;
}

/**
 * Makes the graph of `now` out of that of `before`, if there is one: after an edit, one file of
 * hundreds names something else. For programs with the same options and files, whose imports lead to
 * the same files, and `changed`, those with another text, none of which {@link declaresForOthers}.
 */
export function carryModuleGraph(
  before: ts.Program,
  now: ts.Program,
  changed: ReadonlyMap<ts.SourceFile, ts.SourceFile>
): void {
  const graph = graphs.get(before);
  if (graph && !graphs.has(now))
    graphs.set(now, graph.after(now as ProgramWithReferences, changed));
}

/** Which files of a program another one can see: as TypeScript's builder has it. */
export class ModuleGraph {
  /** By file, those that add to it with `declare module "./it"`. */
  private addedTo = new Map<ts.SourceFile, ts.SourceFile[]>();
  /** By name, the files with a `declare module "name"`; one that has two is there twice. */
  private ambient = new Map<string, ts.SourceFile[]>();
  /** The files of a module that is declared more than once: which one counts is for the whole program. */
  private merged: ReadonlySet<ts.SourceFile> = new Set();
  private direct = new Map<ts.SourceFile, ReadonlySet<ts.SourceFile>>();
  /** {@link direct} the other way round, once it is asked for. */
  private importers?: Map<ts.SourceFile, readonly ts.SourceFile[]>;
  private readonly all = new Map<ts.SourceFile, ReadonlySet<ts.SourceFile>>();

  /** Without modules, every file sees every other. */
  private readonly isOpen: boolean;

  constructor(
    private readonly program: ProgramWithReferences,
    isCarried = false
  ) {
    const { module, outFile } = program.getCompilerOptions();
    this.isOpen = module === ts.ModuleKind.None || !!outFile;
    if (isCarried) return;
    const files = program.getSourceFiles();
    for (const file of files)
      for (const name of modulesDeclaredIn(file)) addToList(this.ambient, name, file);
    const isMerged = (declaring: readonly ts.SourceFile[]) => declaring.length > 1;
    this.merged = new Set([...this.ambient.values()].filter(isMerged).flat());
    for (const file of files) {
      for (const name of collectedFrom(file).moduleAugmentations ?? []) {
        if (!ts.isStringLiteral(name)) continue; // `declare global`
        const to = fileImported(program, file, name);
        if (to) addToList(this.addedTo, to, file);
        if (this.ambient.has(name.text)) addToList(this.ambient, name.text, file);
      }
    }
  }

  /** {@link carryModuleGraph}. */
  after(
    program: ProgramWithReferences,
    changed: ReadonlyMap<ts.SourceFile, ts.SourceFile>
  ): ModuleGraph {
    const graph = new ModuleGraph(program, true);
    const nowOf = (file: ts.SourceFile) => changed.get(file) ?? file;
    graph.addedTo = new Map([...this.addedTo].map(([to, from]) => [nowOf(to), from]));
    graph.ambient = this.ambient;
    graph.merged = this.merged;
    for (const [file, to] of this.direct) {
      // What a comment names isn't among what the program resolved: another file on the disk can
      // have changed it.
      const isAskedAgain = !isInstalled(file.fileName) && modulesNamedIn(file).size > 0;
      if (changed.has(file) || isAskedAgain) continue;
      graph.direct.set(
        file,
        [...to].some((f) => changed.has(f)) ? new Set([...to].map(nowOf)) : to
      );
    }
    return graph;
  }

  /**
   * What `file` names itself: the files of the modules it imports or adds to, those of its
   * references, and those that only its comments name.
   */
  directlyBehind(file: ts.SourceFile): ReadonlySet<ts.SourceFile> {
    let found = this.direct.get(file);
    if (!found) this.direct.set(file, (found = this.namedBy(file)));
    return found;
  }

  /** `file`, and everything that it can see. That is every file, for one that isn't a module. */
  behind(file: ts.SourceFile): ReadonlySet<ts.SourceFile> {
    const known = this.all.get(file);
    if (known) return known;
    const seesAll = this.isOpen || seesEveryFile(file);
    const found = new Set(seesAll ? this.program.getSourceFiles() : [file]);
    if (!seesAll) for (const f of found) this.directlyBehind(f).forEach((to) => found.add(to));
    this.all.set(file, found);
    return found;
  }

  /**
   * The files that can see one of `changed`, and those. What a file declares for others
   * ({@link declaresForOthers}) can be seen by every file.
   * @param others - what a file names in another text than the program's
   */
  seeing(
    changed: Iterable<ts.SourceFile>,
    others: (file: ts.SourceFile) => readonly ts.SourceFile[] = () => []
  ): ReadonlySet<ts.SourceFile> {
    const files = this.program.getSourceFiles();
    if (this.isOpen) return new Set(files);
    const importers = (this.importers ??= this.findImporters());
    const alsoBy = new Map<ts.SourceFile, ts.SourceFile[]>();
    for (const file of files) for (const to of others(file)) addToList(alsoBy, to, file);
    const found = new Set(changed);
    for (const file of found) {
      if (declaresForOthers(file)) return new Set(files);
      importers.get(file)?.forEach((f) => found.add(f));
      alsoBy.get(file)?.forEach((f) => found.add(f));
      // An error about what one of them adds to it can be in either.
      for (const [to, from] of this.addedTo) if (from.includes(file)) found.add(to);
    }
    return found;
  }

  private findImporters(): Map<ts.SourceFile, readonly ts.SourceFile[]> {
    const importers = new Map<ts.SourceFile, ts.SourceFile[]>();
    for (const file of this.program.getSourceFiles()) {
      for (const to of this.directlyBehind(file)) addToList(importers, to, file);
    }
    return importers;
  }

  private namedBy(file: ts.SourceFile): Set<ts.SourceFile> {
    const { program } = this;
    const { imports = [], moduleAugmentations = [] } = collectedFrom(file);
    const found = new Set(this.merged);
    const addFile = (name: string | undefined) => {
      const to = name === undefined ? undefined : program.getSourceFile(name);
      if (to) found.add(to);
    };
    for (const name of [...imports, ...moduleAugmentations]) {
      if (!ts.isStringLiteralLike(name)) continue;
      const to = fileImported(program, file, name);
      for (const f of to ? [to, ...(this.addedTo.get(to) ?? [])] : []) found.add(f);
      for (const f of this.declaring(name.text)) found.add(f);
    }
    for (const { fileName } of file.referencedFiles) {
      addFile(ts.resolveTripleslashReference(fileName, file.fileName));
    }
    program.forEachResolvedTypeReferenceDirective(
      ({ resolvedTypeReferenceDirective: to }) => addFile(to?.resolvedFileName),
      file
    );
    namedInComments(program, file).forEach((to) => found.add(to));
    found.delete(file);
    return found;
  }

  /** The files with a `declare module` for `name`, or for a pattern that it fits (`"*.css"`). */
  private declaring(name: string): readonly ts.SourceFile[] {
    const declared = this.ambient.get(name);
    if (declared) return declared;
    return [...this.ambient].flatMap(([pattern, files]) => {
      const star = pattern.indexOf("*");
      const fits =
        star >= 0 &&
        name.length >= pattern.length - 1 &&
        name.startsWith(pattern.slice(0, star)) &&
        name.endsWith(pattern.slice(star + 1));
      return fits ? files : [];
    });
  }
}

/**
 * Does TypeScript's builder take `file` to see every other one: a file that declares globals? A
 * script that only has `declare module "name"`s doesn't, unlike in `@typesugar/core`'s
 * `declaresGlobals`.
 */
function seesEveryFile(file: ts.SourceFile): boolean {
  const { moduleAugmentations = [] } = collectedFrom(file);
  if (moduleAugmentations.some((name) => !ts.isStringLiteral(name))) return true;
  if (!isScript(file)) return false;
  return !file.statements.every((s) => ts.isModuleDeclaration(s) && ts.isStringLiteral(s.name));
}
