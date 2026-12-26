/**
 * Which files can have a refined value in them: every other file is left alone by the check of the
 * ways to make one (`refined-routes.ts`), which looks at every expression. Only syntax is read.
 */

import * as ts from "typescript";
import {
  declaresGlobals,
  getOrCreateWeak,
  isInCommentLine,
  isSyntheticNode,
  packageNameOfFile,
} from "@typesugar/core";

export const TYPE_SYSTEM = "@typesugar/type-system";

const BRAND = "__refined__";
/** The properties that make a type a refined one, or a frozen one (`refinedBrandOf`, `isFrozenType`). */
const MARKS = [BRAND, "__frozen__"];

/** By program: {@link filesReachingBrand}. */
const reaching = new WeakMap<ts.Program, ReadonlySet<ts.SourceFile> | "all">();

/**
 * Can `file` have a refined value in it: does it declare a type with the brand, or import, through
 * any chain of files, a name that one can come from? It need not name a refined type itself
 * (`f(JSON.parse(s))`, where `f` takes one). A declaration that reaches one through a global scope
 * can be used anywhere, so then every file can.
 */
export function canHoldRefined(program: ts.Program, file: ts.SourceFile): boolean {
  const files = getOrCreateWeak(reaching, program, () => filesReachingBrand(program));
  return files === "all" || files.has(file);
}

/** Names of one file; "all" for whatever it has. */
type Names = ReadonlySet<string> | "all";

function filesReachingBrand(program: ts.Program): ReadonlySet<ts.SourceFile> | "all" {
  const queue = program.getSourceFiles().filter(mayDeclareBrand);
  if (queue.length === 0) return new Set();
  const usersOf = usersOfFiles(program);
  /** By file: its names that a refined value can come from. */
  const refined = new Map<ts.SourceFile, Names>(
    queue.map((file) => [file, withUsers(file, new Set(MARKS))])
  );
  // A set or an array gives what is added to it while it is gone through.
  for (const file of queue) {
    for (const { user, specifier } of usersOf.get(file) ?? []) {
      const names = specifier ? namesImported(specifier, refined.get(file)!) : "all";
      if (names !== "all" && names.size === 0) continue;
      const before = refined.get(user);
      if (before === "all") continue;
      const now = names === "all" ? names : withUsers(user, new Set([...(before ?? []), ...names]));
      if (before && now !== "all" && now.size === before.size) continue;
      refined.set(user, now);
      queue.push(user);
    }
  }
  const found = new Set(refined.keys());
  return [...found].some((file) => declaresGlobals(file) || partsOf(file).isAlsoGlobal)
    ? "all"
    : found;
}

/** Is there a brand in `file` that isn't in a comment? */
function mayDeclareBrand({ text, isDeclarationFile }: ts.SourceFile): boolean {
  for (let at = text.indexOf(BRAND); at >= 0; at = text.indexOf(BRAND, at + 1)) {
    const line = text.slice(text.lastIndexOf("\n", at) + 1, at);
    // A file isn't parsed for this.
    const isComment = isInCommentLine(line);
    if (!isDeclarationFile || !isComment) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// From file to file
// ---------------------------------------------------------------------------

/** A file that has something of another: what an import with `specifier` names, or all of it. */
interface User {
  readonly user: ts.SourceFile;
  readonly specifier?: ts.StringLiteralLike;
}

function usersOfFiles(program: ts.Program): ReadonlyMap<ts.SourceFile, readonly User[]> {
  const all = program.getSourceFiles();
  const users = new Map<ts.SourceFile, User[]>();
  const add = (file: ts.SourceFile, user: User): void => {
    const list = users.get(file);
    if (list) list.push(user);
    else users.set(file, [user]);
  };
  // Scripts, by the modules they declare. One with a `*` can be any.
  const declaring = new Map<string, ts.SourceFile[]>();
  for (const file of all) {
    for (const name of modulesDeclaredIn(file)) {
      const key = name.includes("*") ? "*" : name;
      declaring.set(key, [...(declaring.get(key) ?? []), file]);
    }
  }
  // The file that a name leads to, and a `declare module "x"` that it can mean: TypeScript takes
  // that one if there are both.
  const named = (user: ts.SourceFile, name: ts.StringLiteralLike): ts.SourceFile[] =>
    [moduleFile(program, user, name), declaring.get(name.text), declaring.get("*")]
      .flat()
      .filter((f) => f !== undefined);
  for (const user of all) {
    const { imports = [], moduleAugmentations = [] } = collected(user);
    for (const specifier of imports) {
      // One that TypeScript added (`react/jsx-runtime`) isn't in the text. It is for the JSX, which
      // has its types from there by no name.
      const isAdded = isSyntheticNode(specifier);
      if (isAdded && user.languageVariant !== ts.LanguageVariant.JSX) continue;
      for (const file of named(user, specifier))
        add(file, isAdded ? { user } : { user, specifier });
    }
    for (const name of moduleAugmentations) {
      if (!ts.isStringLiteral(name)) continue;
      const files = new Set(named(user, name));
      // It can use the module's own names.
      for (const file of files) add(file, { user });
      // What it adds to a module, all who import that have. A type that the module has from another
      // file is added to there. A set gives what is added to it while it is gone through.
      for (const file of files) {
        add(user, { user: file });
        for (const specifier of collected(file).imports ?? []) {
          if (isExportedAgain(file, specifier)) named(file, specifier).forEach((f) => files.add(f));
        }
      }
    }
  }
  return users;
}

/** Does `file` export something that it has by the import, or `export … from`, with `specifier`? */
function isExportedAgain(file: ts.SourceFile, specifier: ts.StringLiteralLike): boolean {
  const { parent } = specifier as { parent?: ts.Node };
  if (!parent || ts.isLiteralTypeNode(parent) || ts.isCallExpression(parent)) return false;
  if (!ts.isImportDeclaration(parent)) return true;
  const names = namesImported(specifier, "all");
  if (names === "all") return true;
  const exported = getOrCreateWeak(
    exportedAgain,
    file,
    () => (file.isDeclarationFile && readExportedAgain(file.text)) || partsOf(file).exported
  );
  return [...names].some((name) => exported.has(name));
}

/** By file: the names that it exports, or gives another name to, though it declares them elsewhere. */
const exportedAgain = new WeakMap<ts.SourceFile, ReadonlySet<string>>();

/** What follows an `export` of a declaration that it belongs to, or of a `*`. */
const OF_DECLARATION =
  /[ \t]+(?:declare|const|let|var|function|class|abstract|interface|enum|namespace|module)[ \t]|[ \t]+type[ \t]+[\w$]+[ \t]*[<=]|[ \t]*\*/y;
/** What follows the `import` of `import x = A.B`, or may. */
const OF_ALIAS = /\s*(?:type\s+)?[^\s{}*"',;()=/]*\s*[=/]/y;
const OF_NAMES = /\s*(?:type\s*)?\{/y;

/**
 * What `Parts.exported` has of a declaration file, read from its text: the names in every
 * `export {…}`. Undefined where another form exports something, or may. `effect`'s `Effect.d.ts`,
 * which other files add to, is 1 MB, and is parsed for nothing else (PEP-072).
 */
function readExportedAgain(text: string): ReadonlySet<string> | undefined {
  const found = new Set<string>();
  const words = /\b(?:export|import)\b/g;
  /** Where `what` ends, if the word is followed by it. */
  const after = (what: RegExp): number | undefined => {
    what.lastIndex = words.lastIndex;
    return what.test(text) ? what.lastIndex : undefined;
  };
  let scanner: ts.Scanner | undefined;
  let line = 0;
  let lineEnd = text.indexOf("\n");
  for (let word = words.exec(text); word; word = words.exec(text)) {
    while (lineEnd >= 0 && lineEnd < word.index) {
      line = lineEnd + 1;
      lineEnd = text.indexOf("\n", line);
    }
    const before = text.slice(line, word.index);
    if (isInCommentLine(before)) continue;
    if (word[0] === "import") {
      // `import x = A.B` gives something else a name. The others don't export.
      if (after(OF_ALIAS)) return undefined;
      continue;
    }
    if (after(OF_DECLARATION)) continue;
    const start = after(OF_NAMES);
    // Where no statement can start, it is in a string or a comment.
    if (!start || !/(?:^|[;{}]|\*\/)\s*$/.test(before.slice(-100))) return undefined;
    scanner ??= ts.createScanner(ts.ScriptTarget.Latest, /* skipTrivia */ true);
    scanner.setText(text, start);
    for (let token = scanner.scan(); token !== ts.SyntaxKind.CloseBraceToken; ) {
      if (token === ts.SyntaxKind.EndOfFileToken || scanner.isUnterminated()) return undefined;
      if (scanner.isIdentifier() || scanner.isReservedWord()) found.add(scanner.getTokenValue());
      token = scanner.scan();
    }
    words.lastIndex = scanner.getTokenEnd();
  }
  return found;
}

/** Of a CommonJS module, these can be all that it exports. */
const MAYBE_ALL = new Set(["default", "module.exports"]);

/**
 * The names in the importing file for those of `refined` that the import with `specifier` has.
 * What it exports again counts as a name of the file, by the name it had.
 */
function namesImported(specifier: ts.StringLiteralLike, refined: Names): Names {
  const isRefined = (name: string) => refined === "all" || refined.has(name) || MAYBE_ALL.has(name);
  const { parent } = specifier as { parent?: ts.Node };
  if (parent && ts.isImportDeclaration(parent)) {
    const { name, namedBindings } = parent.importClause ?? {};
    const names = name && isRefined("default") ? [name.text] : [];
    if (namedBindings && ts.isNamespaceImport(namedBindings)) names.push(namedBindings.name.text);
    else if (namedBindings) {
      for (const { name, propertyName } of namedBindings.elements) {
        if (isRefined((propertyName ?? name).text)) names.push(name.text);
      }
    }
    return new Set(names);
  }
  if (parent && ts.isExportDeclaration(parent)) {
    const { exportClause } = parent;
    if (!exportClause) return refined;
    return new Set(
      ts.isNamespaceExport(exportClause)
        ? [exportClause.name.text]
        : exportClause.elements
            .map(({ name, propertyName }) => (propertyName ?? name).text)
            .filter(isRefined)
    );
  }
  // `import("x").A.B`
  if (parent && ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent)) {
    let { qualifier } = parent.parent;
    while (qualifier && ts.isQualifiedName(qualifier)) qualifier = qualifier.left;
    if (qualifier) return new Set([qualifier.text].filter(isRefined));
  }
  return "all";
}

// ---------------------------------------------------------------------------
// Within a file
// ---------------------------------------------------------------------------

/** What the statements of a module say about its names. */
interface Parts {
  /** By a name: the names whose declaration has it, and what it is exported as. */
  readonly users: ReadonlyMap<string, ReadonlySet<string>>;
  /** The names in the statements that export, or give another name to, what is declared elsewhere. */
  readonly exported: ReadonlySet<string>;
  /** Isn't it told here what the module exports? */
  readonly isUnknown: boolean;
  /** Has it an `export as namespace X`? */
  readonly isAlsoGlobal: boolean;
}

const partsOfFiles = new WeakMap<ts.SourceFile, Parts>();
const partsOf = (file: ts.SourceFile): Parts =>
  getOrCreateWeak(partsOfFiles, file, () => findParts(file));

/**
 * `names`, and the other names of `file` whose type can come from them: their declaration has one,
 * or has a name whose declaration does, and so on. By name alone, so it can be too many.
 */
function withUsers(file: ts.SourceFile, names: Set<string>): Names {
  const { users, isUnknown } = partsOf(file);
  if (isUnknown) return "all";
  for (const name of names) for (const user of users.get(name) ?? []) names.add(user);
  return names;
}

function findParts(file: ts.SourceFile): Parts {
  const users = new Map<string, Set<string>>();
  const use = (used: string, by: string): void => {
    const list = users.get(used);
    if (list) list.add(by);
    else users.set(used, new Set([by]));
  };
  const exported = new Set<string>();
  // In JavaScript, types are in comments.
  let isUnknown = !ts.isExternalModule(file) || /\.[cm]?jsx?$/.test(file.fileName);
  let isAlsoGlobal = false;
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement)) continue;
    addExportedAgain(statement, exported);
    if (ts.isNamespaceExportDeclaration(statement)) isAlsoGlobal = true;
    else if (ts.isExportDeclaration(statement)) {
      const { exportClause } = statement;
      if (!exportClause || !ts.isNamedExports(exportClause)) continue;
      for (const { name, propertyName } of exportClause.elements) {
        if (propertyName) use(propertyName.text, name.text);
      }
    } else if (ts.isExportAssignment(statement) && statement.isExportEquals) isUnknown = true;
    else {
      const all = identifiersIn(statement);
      // `f.positive = …` adds to the type of `f`: a statement without names of its own can do that.
      for (const name of namesDeclaredBy(statement) ?? all) for (const used of all) use(used, name);
    }
  }
  return { users, exported, isUnknown, isAlsoGlobal };
}

/** The names in the statement, or in those of a namespace, that export something declared elsewhere. */
function addExportedAgain(statement: ts.Statement, exported: Set<string>): void {
  if (
    ts.isExportDeclaration(statement) ||
    ts.isExportAssignment(statement) ||
    ts.isImportEqualsDeclaration(statement)
  ) {
    identifiersIn(statement, exported);
  }
  let { body } = statement as Partial<ts.ModuleDeclaration>;
  while (body && ts.isModuleDeclaration(body)) body = body.body; // `namespace A.B {}`
  if (body && ts.isModuleBlock(body)) body.statements.forEach((s) => addExportedAgain(s, exported));
}

function identifiersIn(node: ts.Node, found = new Set<string>()): ReadonlySet<string> {
  if (ts.isIdentifier(node)) found.add(node.text);
  ts.forEachChild(node, (child) => void identifiersIn(child, found));
  return found;
}

/** The names that a statement declares; undefined for one that isn't a declaration. */
function namesDeclaredBy(statement: ts.Statement): readonly string[] | undefined {
  if (ts.isExportAssignment(statement)) return ["default"];
  if (ts.isVariableStatement(statement)) {
    // With what a pattern has besides names, which is only too many.
    const { declarations } = statement.declarationList;
    return declarations.flatMap(({ name }) => [...identifiersIn(name)]);
  }
  if (
    ts.isFunctionDeclaration(statement) ||
    ts.isClassDeclaration(statement) ||
    ts.isInterfaceDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement) ||
    ts.isEnumDeclaration(statement) ||
    ts.isModuleDeclaration(statement) ||
    ts.isImportEqualsDeclaration(statement)
  ) {
    const isDefault = ts
      .getModifiers(statement)
      ?.some(({ kind }) => kind === ts.SyntaxKind.DefaultKeyword);
    return [...(statement.name ? [statement.name.text] : []), ...(isDefault ? ["default"] : [])];
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// What TypeScript has found
// ---------------------------------------------------------------------------

/**
 * What TypeScript collected from a file to make the program: the specifiers of its imports,
 * re-exports, `import(...)` types and calls, the names in the `declare module` and `declare
 * global` of a module, and the modules that a script declares. Its statements may not be parsed
 * yet (PEP-072).
 */
const collected = (file: ts.SourceFile) =>
  file as {
    readonly imports?: readonly ts.StringLiteralLike[];
    readonly moduleAugmentations?: readonly (ts.StringLiteral | ts.Identifier)[];
    readonly ambientModuleNames?: readonly string[];
  };

/** The names of the modules that a script declares. TypeScript only collects a declaration file's. */
function modulesDeclaredIn(file: ts.SourceFile): readonly string[] {
  if (file.isDeclarationFile) return collected(file).ambientModuleNames ?? [];
  if (ts.isExternalModule(file)) return []; // There it adds to a module.
  return file.statements.flatMap((s) =>
    ts.isModuleDeclaration(s) && ts.isStringLiteral(s.name) ? s.name.text : []
  );
}

/** The file that the program resolved `specifier` to. */
function moduleFile(
  program: ts.Program,
  file: ts.SourceFile,
  specifier: ts.StringLiteralLike
): ts.SourceFile | undefined {
  const { getResolvedModuleFromModuleSpecifier: resolve } = program as unknown as {
    getResolvedModuleFromModuleSpecifier(
      specifier: ts.StringLiteralLike,
      file: ts.SourceFile
    ): ts.ResolvedModuleWithFailedLookupLocations | undefined;
  };
  const found = resolve(specifier, file)?.resolvedModule;
  const target = found && program.getSourceFile(found.resolvedFileName);
  // Of a package that is installed twice, TypeScript reads one copy, and has only its imports.
  const { redirectInfo } = (target ?? {}) as { redirectInfo?: { redirectTarget: ts.SourceFile } };
  return redirectInfo?.redirectTarget ?? target;
}

/**
 * Is `file` the module that declares the brand? It defines `unsafeRefine` and
 * the checked constructors, and its casts are how they work.
 */
export function declaresBrand(file: ts.SourceFile): boolean {
  return (
    packageNameOfFile(file.fileName) === TYPE_SYSTEM &&
    file.statements.some(
      (s) =>
        ts.isVariableStatement(s) &&
        s.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === BRAND)
    )
  );
}
