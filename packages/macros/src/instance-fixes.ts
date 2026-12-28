/**
 * Fixes for a missing or in-place-derived typeclass instance: `@derive` on a
 * type of the project or an import of an instance a package ships (TS9001,
 * TS9106, TS9107), and a declared `derived<...>()` const in place of an instance
 * `summon`/`implicit()` derived where it was used (TS9009). A fix is offered only
 * where the result is known to work; anything else keeps the diagnostic's prose help.
 *
 * Imports nothing that imports `typeclass.ts` (no cycle). What a name means is
 * read from declarations through the checker; nothing here looks for something
 * a macro generated.
 */

import * as ts from "typescript";
import {
  addDeriveEdit,
  getOrCreateWeak,
  importEdit,
  importSpecifierOf,
  indentAt,
  jsDocTagEdit,
  isSyntheticNode,
  newLineOf,
  printFixNode,
  removeImportEdit,
  replaceNodeEdit,
  resolveModuleFileName,
  resolveModuleInProgram,
  sameTypeclassRef,
  startWithAttachedComments,
  topLevelNames,
  usesOfImport,
  type DiagnosticFix,
  type FixEdit,
  type MacroContext,
  type TypeclassRef,
  recordAnswer,
} from "@typesugar/core";
import { suggestedInstanceName } from "./derived-in-place.js";
import { type InstanceType, soughtText } from "./generic-instance.js";
import { mayCaptureOtherTypes } from "./instance-capture.js";
import { nameOf, type PlacedInstance } from "./instance-lookup.js";
import { misplacedImplOf } from "./instance-scanner.js";
import { type AskedIn, type Elsewhere, instanceElsewhere } from "./instances-elsewhere.js";
import { resolveTypeclassNameAt } from "./typeclass-identity.js";

type DerivableDeclaration = ts.InterfaceDeclaration | ts.ClassDeclaration | ts.TypeAliasDeclaration;

/** The declaration of `type`, when the project owns it and `@derive` can go on it. */
export function ownedDeclaration(
  ctx: MacroContext,
  type: ts.Type
): DerivableDeclaration | undefined {
  // The type's own declaration first; an alias only for an anonymous type.
  for (const sym of [type.symbol, type.aliasSymbol]) {
    const decls = (sym?.declarations ?? []).filter(
      (d): d is DerivableDeclaration =>
        ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d) || ts.isTypeAliasDeclaration(d)
    );
    // A merged declaration has no one place for the tag.
    if (decls.length !== 1 || sym!.declarations!.length !== 1) continue;
    const decl = decls[0];
    const sf = decl.getSourceFile();
    if (
      decl.name &&
      !decl.typeParameters?.length &&
      ts.isSourceFile(decl.parent) &&
      !sf.isDeclarationFile &&
      !ctx.program.isSourceFileFromExternalLibrary(sf)
    ) {
      return decl;
    }
  }
  return undefined;
}

/** The import that brings `typeclass` into `sf` under its own name; null: already there. */
function typeclassImport(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  sf: ts.SourceFile,
  at: ts.Node
): FixEdit | null | undefined {
  const here = resolveTypeclassNameAt(ctx.typeChecker, typeclass.name, at, ctx.program);
  if (here) return sameTypeclassRef(here, typeclass) ? null : undefined;
  if (topLevelNames(sf).has(typeclass.name)) return undefined;
  // From the package this file imports it from.
  for (const stmt of ctx.sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const named = stmt.importClause?.namedBindings;
    if (!named || !ts.isNamedImports(named)) continue;
    for (const el of named.elements) {
      if ((el.propertyName ?? el.name).text !== typeclass.name) continue;
      const ref = resolveTypeclassNameAt(ctx.typeChecker, el.name.text, stmt, ctx.program);
      if (!ref || !sameTypeclassRef(ref, typeclass)) continue;
      const module = stmt.moduleSpecifier.text;
      // A relative specifier means another module from another directory.
      if (module.startsWith(".") || !resolveModuleFileName(ctx.program, module, sf)) continue;
      return importEdit(sf, module, [{ name: typeclass.name, typeOnly: true }]);
    }
  }
  return undefined;
}

/**
 * Derives `typeclass` for a declared type: undefined when that works,
 * otherwise the types that still lack an instance (none known: empty).
 */
export type TryDerive = (
  type: ts.Type,
  declaration: DerivableDeclaration
) => readonly (ts.Type | undefined)[] | undefined;

/**
 * What to do about the instances that `sought` lacks (those that a derivation found none for in its
 * fields), as a help line and, where possible, a fix:
 *
 * - an instance that the file can import for one of them: import it. The
 *   rest, if any, are reported again, with their own fix, once it is there.
 * - with none, `@derive(TC)` on every type the project declares, and on the
 *   types of their fields in turn; only when each can then be derived, so the
 *   fix doesn't just move the error.
 */
export function missingInstancesFix(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  types: readonly (ts.Type | undefined)[],
  tryDerive: TryDerive
): { help?: string; fix?: DiagnosticFix } {
  const known = types.flatMap((type) => (type ? { typeclass, type } : []));
  const imported = importInstancesFix(ctx, known);
  return imported.help ? imported : { fix: addDeriveFix(ctx, typeclass, types, tryDerive) };
}

/** How to import instances for `all`, as far as the file can. */
export function importInstancesFix(
  ctx: MacroContext,
  all: readonly InstanceType[],
  askedIn?: AskedIn
): { help?: string; fix?: DiagnosticFix } {
  const byModule = new Map<string, Map<string, Elsewhere>>();
  let isSafe = true;
  const lines = new Set<string>();
  for (const sought of all) {
    const { typeclass, type } = sought;
    const one = instanceElsewhere(ctx, sought, askedIn);
    if (!one) continue;
    const { module, name, isDefault } = one;
    const file = resolveModuleInProgram(ctx.program, module, ctx.sourceFile);
    if (mayCaptureOtherTypes(ctx, typeclass, type, "file")) isSafe = false;
    if (file && !canLoadToo(ctx.program, ctx.sourceFile, file)) isSafe = false;
    if (!byModule.has(module)) byModule.set(module, new Map());
    byModule.get(module)!.set(name, one);
    lines.add(
      `${module} has an instance for ${soughtText(ctx, sought)}: ` +
        `import ${isDefault ? name : `{ ${name} }`} from "${module}"`
    );
  }
  if (byModule.size === 0) return {};
  const help = [...lines].join("\n    ");
  const taken = topLevelNames(ctx.sourceFile);
  const edits: FixEdit[] = [];
  for (const [module, instances] of byModule) {
    if ([...instances.keys()].some((name) => taken.has(name))) return { help };
    const edit = importEdit(ctx.sourceFile, module, [...instances.values()]);
    if (!edit) return { help };
    edits.push(edit);
  }
  const what = [...byModule].map(([m, names]) => `${[...names.keys()].join(", ")} from "${m}"`);
  return {
    help,
    fix: {
      id: "import-instance",
      description: `Import ${what.join(" and ")}`,
      preferred: true,
      safe: isSafe,
      edits,
    },
  };
}

export function addDeriveFix(
  ctx: MacroContext,
  typeclass: TypeclassRef,
  types: readonly (ts.Type | undefined)[],
  tryDerive: TryDerive
): DiagnosticFix | undefined {
  const declarations = new Set<DerivableDeclaration>();
  let captures = false;
  const pending = [...types];
  while (pending.length > 0) {
    const type = pending.pop();
    const decl = type && ownedDeclaration(ctx, type);
    if (!decl) return undefined;
    if (declarations.has(decl)) continue;
    declarations.add(decl);
    captures ||= mayCaptureOtherTypes(ctx, typeclass, type, "project");
    const missing = tryDerive(type, decl);
    if (missing?.length === 0) return undefined;
    pending.push(...(missing ?? []));
  }
  if (declarations.size === 0) return undefined;
  const edits: FixEdit[] = [];
  const add = (edit: FixEdit): void => {
    // Two types of one file need its import once; an import and a tag can both go at its start.
    const { file, start, newText } = edit;
    if (!edits.some((e) => e.file === file && e.start === start && e.newText === newText)) {
      edits.push(edit);
    }
  };
  for (const decl of declarations) {
    const sf = decl.getSourceFile();
    const tag = addDeriveEdit(sf, decl, typeclass.name, ctx.typeChecker);
    const imported = typeclassImport(ctx, typeclass, sf, decl);
    if (!tag || imported === undefined) return undefined;
    if (imported) add(imported);
    add(tag);
  }
  const names = [...declarations].map((d) => d.name!.text).join(", ");
  return {
    id: "add-derive",
    description: `Add @derive(${typeclass.name}) to ${names}`,
    preferred: true,
    safe: !captures,
    edits,
  };
}

/** Gives the value that `instance` is a tag. Undefined if the tag would go to another value too. */
export function addTagFix(instance: PlacedInstance): DiagnosticFix | undefined {
  const { origin } = instance.resolved;
  if (!origin || isSyntheticNode(origin)) return undefined;
  const misplaced = misplacedImplOf(origin);
  if (misplaced) return ownLineFix(misplaced);
  const parent = ts.isVariableDeclaration(origin) ? origin.parent : undefined;
  const list = parent && ts.isVariableDeclarationList(parent) ? parent : undefined;
  if (list && list.declarations.length > 1) return undefined;
  const edit = jsDocTagEdit(origin.getSourceFile(), list ? list.parent : origin, ["@impl"]);
  return (
    edit && {
      id: "add-impl-tag",
      description: `Add /** @impl */ to ${nameOf(instance)}`,
      preferred: true,
      safe: true,
      edits: [edit],
    }
  );
}

/** Moves a tag to a line of its own. */
function ownLineFix(tag: ts.JSDocTag): DiagnosticFix {
  const file = tag.getSourceFile();
  const { text } = file;
  const end = tag.getStart(file);
  const start = text.slice(0, end).trimEnd().length;
  const newText = `${newLineOf(file)}${indentAt(file, tag.parent.getStart(file))} * `;
  return {
    id: "add-impl-tag",
    description: "Move @impl to a line of its own",
    preferred: true,
    safe: true,
    edits: [{ file: file.fileName, start, end, newText }],
  };
}

/** Is the import `specifier` used anywhere but at `except`? */
function isUsedElsewhere(
  ctx: MacroContext,
  specifier: ts.ImportSpecifier,
  except: readonly ts.Node[]
): boolean {
  return usesOfImport(ctx, specifier).some((use) => !except.includes(use));
}

/**
 * How to call `derived` in this file: its local name and the edit to the
 * imports it needs, if any. `unused` is an import specifier (`summon`'s) the
 * fix leaves without a use: `derived` takes its place, or it is removed.
 */
function derivedCallee(
  ctx: MacroContext,
  unused?: ts.ImportSpecifier
): { name: string; edits: FixEdit[] } | undefined {
  const sf = ctx.sourceFile;
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const named = stmt.importClause?.namedBindings;
    if (!named || !ts.isNamedImports(named) || stmt.importClause?.isTypeOnly) continue;
    const el = named.elements.find((e) => (e.propertyName ?? e.name).text === "derived");
    const summoned = named.elements.some((e) => (e.propertyName ?? e.name).text === "summon");
    const module = stmt.moduleSpecifier.text;
    if (el && (summoned || module === "typesugar" || module === "@typesugar/macros")) {
      const removed = unused && removeImportEdit(sf, unused);
      return { name: el.name.text, edits: removed ? [removed] : [] };
    }
  }
  if (topLevelNames(sf).has("derived")) return undefined;
  if (unused) {
    const edit = replaceNodeEdit(unused, "derived", sf);
    return edit && { name: "derived", edits: [edit] };
  }
  if (!resolveModuleFileName(ctx.program, "typesugar", sf)) return undefined;
  const edit = importEdit(sf, "typesugar", [{ name: "derived" }]);
  return edit && { name: "derived", edits: [edit] };
}

/** A TS9009 fix of one file, whose edits depend on the file's other ones. */
interface InPlaceFix {
  fix: DiagnosticFix;
  /** The `summon` this fix replaces, and the import it comes from. */
  callee?: ts.Identifier;
  specifier?: ts.ImportSpecifier;
  /** The edits apart from the imports'. */
  own: FixEdit[];
  /** `summon` becomes `derived` where it is; else a const is added. */
  replaces: boolean;
}

/** The TS9009 fixes made in a file transform (its context). */
const inPlaceFixes = new WeakMap<MacroContext, InPlaceFix[]>();

/**
 * Add a TS9009 fix, and settle the edits of all the file has so far: the last
 * use of `summon` to go takes its import along, which `noUnusedLocals` would
 * report. So consts that together are all its uses are one fix. Added consts
 * go one at a time, after those: where each belongs depends on the ones
 * before (an instance for a field must be above the one that uses it), which
 * the next check knows. The ones that wait are not preferred.
 *
 * The fixes are changed in place: their diagnostics are already emitted, and
 * read only once the file is done.
 */
function settleInPlaceFixes(ctx: MacroContext, added: InPlaceFix): DiagnosticFix {
  const all = inPlaceFixes.get(ctx) ?? [];
  all.push(added);
  inPlaceFixes.set(ctx, all);
  const replacing = all.filter((f) => f.replaces);
  const next = replacing.length > 0 ? undefined : (all.find((f) => f.fix.safe) ?? all[0]);
  for (const f of all) {
    const together = f.replaces ? replacing.filter((o) => o.specifier === f.specifier) : [f];
    const callees = together.flatMap((o) => o.callee ?? []);
    const unused =
      f.specifier && !isUsedElsewhere(ctx, f.specifier, callees) ? f.specifier : undefined;
    const callee = derivedCallee(ctx, unused);
    const own = unused ? together.flatMap((o) => o.own) : f.own;
    f.fix.edits = [...(callee?.edits ?? []), ...own];
    f.fix.preferred = f.replaces || f === next;
  }
  return added.fix;
}

/**
 * `export const eqPoint = summon<Eq<Point>>()` → `... = derived<Eq<Point>>()`.
 * Safe when no other type is then given this instance, in this file or, for an
 * exported one, in any other of the project.
 */
export function summonToDerivedFix(
  ctx: MacroContext,
  call: ts.CallExpression,
  typeclass: TypeclassRef,
  type: ts.Type | undefined
): DiagnosticFix | undefined {
  if (isSyntheticNode(call) || !ts.isIdentifier(call.expression)) return undefined;
  const specifier = importSpecifierOf(ctx, call.expression);
  const callee = specifier && derivedCallee(ctx);
  const edit = callee && replaceNodeEdit(call.expression, callee.name, ctx.sourceFile);
  if (!edit) return undefined;
  const fix: DiagnosticFix = {
    id: "summon-to-derived",
    description: "Declare the instance with derived<...>()",
    preferred: true,
    safe: !mayCaptureOtherTypes(ctx, typeclass, type, isExported(call) ? "project" : "file"),
    edits: [],
  };
  return settleInPlaceFixes(ctx, {
    fix,
    callee: call.expression,
    specifier,
    own: [edit],
    replaces: true,
  });
}

/** Is the const `call` initializes exported? A separate `export` in the file may name it. */
function isExported(call: ts.CallExpression): boolean {
  let node: ts.Node = call;
  while (node.parent && !ts.isSourceFile(node.parent)) node = node.parent;
  return (
    (ts.canHaveModifiers(node) &&
      !!ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) ||
    call
      .getSourceFile()
      .statements.some((s) => ts.isExportDeclaration(s) || ts.isExportAssignment(s))
  );
}

/**
 * Declare the instance once in this file and use it: `const eqPoint =
 * derived<Eq<Point>>();`. `node` is the call the instance was derived at,
 * `instance` the type to derive (`Eq<Point>`), and `expression` the
 * derivation, read for what it refers to.
 *
 * The const goes directly after the imports, or after the last declaration
 * the derivation refers to. Safe only when nothing can run before it: every
 * statement above it only declares something, and no module this file imports
 * imports it back (a cycle could call its functions first), and when no other
 * type here would be given this instance. It is not exported, which would
 * change the module's API.
 */
export function declareInstanceFix(
  ctx: MacroContext,
  node: ts.Node,
  instance: ts.TypeNode,
  typeclass: TypeclassRef,
  type: ts.Type | undefined,
  typeName: string,
  expression: ts.Expression
): DiagnosticFix | undefined {
  if (isSyntheticNode(node)) return undefined;
  const sf = ctx.sourceFile;
  let statement: ts.Node = node;
  while (statement.parent && !ts.isSourceFile(statement.parent)) statement = statement.parent;
  const { statements } = sf;
  const used = statements.indexOf(statement as ts.Statement);
  if (used < 0 || !namesModuleTypes(ctx, instance)) return undefined;

  const name = suggestedInstanceName(typeclass.name, typeName);
  if (mentions(sf, name)) return undefined;

  let at = 0;
  while (at < statements.length && isPreamble(statements[at])) at++;
  statements.forEach((stmt, i) => {
    if (ts.isImportDeclaration(stmt)) return;
    const names = topLevelNames({ statements: [stmt] } as unknown as ts.SourceFile);
    if (refersTo(expression, names)) at = Math.max(at, i + 1);
  });
  // Used while the module loads, above what the instance is made from.
  if (used < at && !isInert(ctx, statements[used])) return undefined;
  // `summon<...>()` becomes the const's name; `implicit()` finds it in scope.
  const isSummon = ts.isCallExpression(node) && node.typeArguments?.length === 1;
  const safe =
    statements.slice(0, at).every((stmt) => isInert(ctx, stmt)) &&
    // An import further down is loaded first, but a CommonJS build binds it there.
    !statements.slice(at).some(ts.isImportDeclaration) &&
    !isInImportCycle(ctx.program, sf) &&
    !mayCaptureOtherTypes(ctx, typeclass, type, "file") &&
    // Nothing written refers to a const that only `implicit()` finds.
    (isSummon || ctx.program.getCompilerOptions().noUnusedLocals !== true);

  const callee = derivedCallee(ctx);
  if (!callee) return undefined;
  const f = ts.factory;
  const declaration = f.createVariableStatement(
    undefined,
    f.createVariableDeclarationList(
      [
        f.createVariableDeclaration(
          name,
          undefined,
          undefined,
          f.createCallExpression(f.createIdentifier(callee.name), [instance], [])
        ),
      ],
      ts.NodeFlags.Const
    )
  );
  const nl = newLineOf(sf);
  const printed = printFixNode(declaration, sf);
  const next = statements[at];
  const pos = next ? startWithAttachedComments(sf, next) : statements[at - 1].end;
  const insert: FixEdit = {
    file: sf.fileName,
    start: pos,
    end: pos,
    newText: next ? printed + nl + nl + indentAt(sf, pos) : nl + nl + printed,
  };
  const use = isSummon ? replaceNodeEdit(node, name, sf) : undefined;
  const summon = isSummon && ts.isIdentifier(node.expression) ? node.expression : undefined;
  const fix: DiagnosticFix = {
    id: "declare-derived-instance",
    description: `Declare ${name} with derived<...>()`,
    preferred: true,
    safe,
    edits: [],
  };
  return settleInPlaceFixes(ctx, {
    fix,
    callee: summon,
    specifier: summon && importSpecifierOf(ctx, summon),
    own: use ? [insert, use] : [insert],
    replaces: false,
  });
}

/** An import, or a directive such as `"use strict"`. */
function isPreamble(stmt: ts.Statement): boolean {
  return (
    ts.isImportDeclaration(stmt) ||
    (ts.isExpressionStatement(stmt) && ts.isStringLiteral(stmt.expression))
  );
}

/** Does `stmt` only declare something, without running any of the file's code? */
function isInert(ctx: MacroContext, stmt: ts.Statement): boolean {
  if (
    isPreamble(stmt) ||
    ts.isInterfaceDeclaration(stmt) ||
    ts.isTypeAliasDeclaration(stmt) ||
    ts.isFunctionDeclaration(stmt) ||
    ts.isEmptyStatement(stmt) ||
    ts.isExportDeclaration(stmt)
  ) {
    return true;
  }
  if (ts.canHaveModifiers(stmt) && ts.getModifiers(stmt)?.some(isDeclareModifier)) return true;
  if (ts.isClassDeclaration(stmt)) {
    return (
      !stmt.heritageClauses?.some((h) => h.token === ts.SyntaxKind.ExtendsKeyword) &&
      !ts.getDecorators(stmt)?.length &&
      stmt.members.every(
        (m) =>
          !ts.isClassStaticBlockDeclaration(m) &&
          !(m.name && ts.isComputedPropertyName(m.name)) &&
          !(ts.canHaveDecorators(m) && ts.getDecorators(m)?.length) &&
          !(ts.isPropertyDeclaration(m) && m.initializer && isStatic(m))
      )
    );
  }
  return (
    ts.isVariableStatement(stmt) &&
    stmt.declarationList.declarations.every(
      (d) => ts.isIdentifier(d.name) && (!d.initializer || isInertValue(ctx, d.initializer))
    )
  );
}

function isStatic(member: ts.PropertyDeclaration): boolean {
  return !!ts.getModifiers(member)?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword);
}

function isDeclareModifier(modifier: ts.Modifier): boolean {
  return modifier.kind === ts.SyntaxKind.DeclareKeyword;
}

/** A literal, a function, an object of those, or another declared instance. */
function isInertValue(ctx: MacroContext, value: ts.Expression): boolean {
  if (
    ts.isParenthesizedExpression(value) ||
    ts.isAsExpression(value) ||
    ts.isSatisfiesExpression(value)
  ) {
    return isInertValue(ctx, value.expression);
  }
  if (ts.isObjectLiteralExpression(value)) {
    return value.properties.every(
      (p) =>
        !!p.name &&
        !ts.isComputedPropertyName(p.name) &&
        (ts.isPropertyAssignment(p)
          ? isInertValue(ctx, p.initializer)
          : !ts.isShorthandPropertyAssignment(p))
    );
  }
  if (ts.isCallExpression(value)) {
    if (value.arguments.length > 0 || !ts.isIdentifier(value.expression)) return false;
    const specifier = importSpecifierOf(ctx, value.expression);
    const imported = specifier && (specifier.propertyName ?? specifier.name).text;
    return imported === "derived" || imported === "summon";
  }
  return (
    ts.isArrowFunction(value) ||
    ts.isFunctionExpression(value) ||
    ts.isLiteralExpression(value) ||
    value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword ||
    value.kind === ts.SyntaxKind.NullKeyword
  );
}

/** What a module loads, directly or not. */
interface Loaded {
  readonly files: ReadonlySet<ts.SourceFile>;
  /** Not all of it is known: only a `.d.ts` is there beside a JavaScript file, or nothing. */
  readonly hasMore: boolean;
}

const loadedByModule = new WeakMap<ts.Program, Map<ts.SourceFile, Loaded>>();

/** Types-only imports don't count, nor does `import()`, which runs later. */
function loadedBy(program: ts.Program, file: ts.SourceFile): Loaded {
  const known = getOrCreateWeak(loadedByModule, program, () => new Map<ts.SourceFile, Loaded>());
  let loaded = known.get(file);
  if (!loaded) {
    const files = new Set<ts.SourceFile>();
    let hasMore = false;
    const pending = [file];
    for (let next = pending.pop(); next && !hasMore; next = pending.pop()) {
      for (const { specifier, target } of loadedDirectly(program, next)) {
        const unread = target ? describesJavaScript(target) : mayBeScript(specifier.text);
        if (unread && /^[./]/.test(specifier.text)) hasMore = true;
        if (!target || target.isDeclarationFile || files.has(target)) continue;
        files.add(target);
        pending.push(target);
      }
    }
    known.set(file, (loaded = { files, hasMore }));
  }
  return loaded;
}

/** The modules that `file` loads itself. */
function loadedDirectly(
  program: ts.Program,
  file: ts.SourceFile
): { readonly specifier: ts.StringLiteralLike; readonly target: ts.SourceFile | undefined }[] {
  const checker = program.getTypeChecker();
  return loadedSpecifiers(file).map((specifier) => {
    // The checker only knows the modules of imports, not of a `require` call.
    const module = checker.getSymbolAtLocation(specifier);
    const target =
      module?.declarations?.find(ts.isSourceFile) ??
      resolveModuleInProgram(program, specifier.text, file);
    return { specifier, target };
  });
}

/** May a module that `file` loads load `file`? */
function isInImportCycle(program: ts.Program, file: ts.SourceFile): boolean {
  const { files, hasMore } = loadedBy(program, file);
  return hasMore || files.has(file);
}

/**
 * Can `file` load `module` too, and the program do what it did? Not where that makes a cycle, which can
 * need a value before it is there. Nor where nothing loads `module` yet: it can be a test, or a program.
 */
function canLoadToo(program: ts.Program, file: ts.SourceFile, module: ts.SourceFile): boolean {
  if (module.isDeclarationFile) return true;
  const { files, hasMore } = loadedBy(program, module);
  return !hasMore && !files.has(file) && loadedModules(program).has(module);
}

const loadedInProgram = new WeakMap<ts.Program, ReadonlySet<ts.SourceFile>>();

/** The files of `program` that another one loads. */
function loadedModules(program: ts.Program): ReadonlySet<ts.SourceFile> {
  return getOrCreateWeak(loadedInProgram, program, () => {
    const files = program.getSourceFiles().filter((f) => !f.isDeclarationFile);
    const targets = files.flatMap((f) => loadedDirectly(program, f).map(({ target }) => target));
    return new Set(targets.filter((target) => target !== undefined));
  });
}

/** Can `text`, a relative specifier that leads to nothing, name a script? `./a.css` can't. */
function mayBeScript(text: string): boolean {
  return /\/[^/.]*$|\.[cm]?jsx?$|^\.\.?$/.test(text);
}

/** Is `file` the `.d.ts` of a JavaScript file next to it, whose imports nobody has read? */
function describesJavaScript(file: ts.SourceFile): boolean {
  const js = file.fileName.replace(/\.d\.([cm]?)ts$/, ".$1js");
  if (js === file.fileName || typeof ts.sys === "undefined") return false;
  recordAnswer("exists", js);
  return ts.sys.fileExists(js);
}

/** The specifiers of the modules `sf` loads: its imports, re-exports and `require` calls. */
function loadedSpecifiers(sf: ts.SourceFile): ts.StringLiteralLike[] {
  const found: ts.StringLiteralLike[] = [];
  const add = (e: ts.Expression | undefined): void => {
    if (e && ts.isStringLiteralLike(e)) found.push(e);
  };
  for (const stmt of sf.statements) add(loadedSpecifier(stmt));
  if (!/\brequire\b/.test(sf.text)) return found;
  const visit = (n: ts.Node): void => {
    if (ts.isExternalModuleReference(n)) {
      if (!(n.parent as ts.ImportEqualsDeclaration).isTypeOnly) add(n.expression);
    } else if (
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === "require"
    ) {
      add(n.arguments[0]);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

function loadedSpecifier(stmt: ts.Statement): ts.Expression | undefined {
  if (ts.isExportDeclaration(stmt)) return stmt.isTypeOnly ? undefined : stmt.moduleSpecifier;
  if (!ts.isImportDeclaration(stmt)) return undefined;
  const clause = stmt.importClause;
  if (clause?.isTypeOnly) return undefined;
  const named = clause?.namedBindings;
  const onlyTypes =
    !clause?.name &&
    !!named &&
    ts.isNamedImports(named) &&
    named.elements.length > 0 &&
    named.elements.every((e) => e.isTypeOnly);
  return onlyTypes ? undefined : stmt.moduleSpecifier;
}

/** Does the file use `name` as an identifier anywhere? */
function mentions(root: ts.Node, name: string): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isIdentifier(n) && n.text === name) found = true;
    else ts.forEachChild(n, visit);
  };
  visit(root);
  return found;
}

/** Does a value position of the generated `expression` name one of `names`? */
function refersTo(expression: ts.Expression, names: ReadonlySet<string>): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found || ts.isTypeNode(n)) return;
    if (ts.isIdentifier(n) && names.has(n.text)) found = true;
    else ts.forEachChild(n, visit);
  };
  visit(expression);
  return found;
}

/** Does every name in the type mean the same thing at the top level of the file? */
function namesModuleTypes(ctx: MacroContext, type: ts.TypeNode): boolean {
  let ok = true;
  const visit = (n: ts.Node): void => {
    if (!ok) return;
    if (ts.isTypeReferenceNode(n) && !isSyntheticNode(n)) {
      let root: ts.EntityName = n.typeName;
      while (ts.isQualifiedName(root)) root = root.left;
      const decl = ctx.typeChecker.getSymbolAtLocation(root)?.declarations?.[0];
      let scope: ts.Node | undefined = decl?.parent;
      while (scope && !ts.isSourceFile(scope) && !isScope(scope)) scope = scope.parent;
      if (!scope || !ts.isSourceFile(scope)) ok = false;
    }
    ts.forEachChild(n, visit);
  };
  visit(type);
  return ok;
}

function isScope(node: ts.Node): boolean {
  return ts.isBlock(node) || ts.isModuleBlock(node) || ts.isFunctionLike(node);
}

/**
 * The type node `TC<T>` for an `= implicit()` parameter, whose call names
 * neither: only when both plain names mean the right thing at the call.
 */
export function instanceTypeNodeAt(
  ctx: MacroContext,
  at: ts.Node,
  typeclass: TypeclassRef,
  type: ts.Type
): ts.TypeNode | undefined {
  if (isSyntheticNode(at)) return undefined;
  const here = resolveTypeclassNameAt(ctx.typeChecker, typeclass.name, at, ctx.program);
  if (!here || !sameTypeclassRef(here, typeclass)) return undefined;
  const symbol = type.aliasSymbol ?? type.symbol;
  if (!symbol || type.aliasTypeArguments?.length) return undefined;
  if (ctx.typeChecker.isArrayType(type) || ctx.typeChecker.isTupleType(type)) return undefined;
  if (symbol.declarations?.some((d) => "typeParameters" in d && !!d.typeParameters))
    return undefined;
  const checker = ctx.typeChecker;
  let named = checker.resolveName(symbol.name, ctx.sourceFile, ts.SymbolFlags.Type, false);
  if (named && named.flags & ts.SymbolFlags.Alias) named = checker.getAliasedSymbol(named);
  if (named !== symbol) return undefined;
  const f = ts.factory;
  return f.createTypeReferenceNode(typeclass.name, [f.createTypeReferenceNode(symbol.name)]);
}
