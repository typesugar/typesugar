/**
 * Services and layers, found by declaration identity.
 *
 * What a `@service` or `@layer` is, and which layer provides which service,
 * is derived from the DECLARATIONS, resolved through the checker:
 *
 * - A **service** is the symbol a service reference resolves to, after
 *   import aliases are followed: an `@service` interface, or a
 *   `Context.Tag` class / tag value. `resolveLayer<Database>()`,
 *   `@layer(Database)` and `Layer<Database, …>` all name the same service
 *   exactly when they resolve to the same declaration, whatever each file
 *   calls it (a renamed import is the same service; two unrelated
 *   `Database` interfaces in different modules are two services).
 * - A **layer** is a `const` whose `@layer(Service, { requires })`
 *   decorator resolves (through the file's imports) to this package's
 *   `layer`. Its entry is derived from that declaration on demand and cached
 *   per `ts.Program` ({@link getProgramLayers}, {@link getLayerDeclaration}).
 *
 * Shape (CLAUDE.md "Resolving things a macro just generated"): derive from
 * the declaration and cache by identity. Nothing is written while a defining
 * file expands, so the answer does not depend on which file the transformer
 * visits first, and a re-transformed file (watch mode, language service)
 * never sees entries from its earlier source: each edit is a new Program.
 * It is safe because nothing read here is synthesized by a pass: the
 * decorators, the declarations they sit on and the files' imports are all in
 * the source before any pass starts.
 *
 * @module
 */

import * as ts from "typescript";
import { isJSDocTagAtLineStart, isSyntheticNode } from "@typesugar/core";

// ---------------------------------------------------------------------------
// Which decorator is this package's macro: decided through the checker
// ---------------------------------------------------------------------------

/** Module specifiers that export this package's `service` / `layer`. */
function isEffectMacroModule(specifier: string): boolean {
  return specifier === "@typesugar/effect" || specifier.startsWith("@typesugar/effect/");
}

function importsEffectMacros(sourceFile: ts.SourceFile): boolean {
  return sourceFile.statements.some(
    (s) =>
      ts.isImportDeclaration(s) &&
      ts.isStringLiteral(s.moduleSpecifier) &&
      isEffectMacroModule(s.moduleSpecifier.text)
  );
}

/**
 * Is `fileName` part of this package (`@typesugar/effect`)? The same mapping
 * from a declaring file to its package that the transformer uses to resolve a
 * macro reference (`resolveModuleSpecifier` in transformer-core): the last
 * `node_modules/<pkg>` segment (pnpm's `.pnpm` store segment skipped), or,
 * inside this monorepo, the `packages/effect/` directory.
 */
function isEffectPackageFile(fileName: string): boolean {
  const normalized = fileName.replace(/\\/g, "/");
  const packages = [...normalized.matchAll(/\/node_modules\/((?:@[^/]+\/)?[^/]+)/g)]
    .map((m) => m[1])
    .filter((p) => !p.startsWith("."));
  if (packages.length > 0) return packages[packages.length - 1] === "@typesugar/effect";
  return /\/packages\/effect\//.test(normalized);
}

/**
 * Is `symbol`, after import aliases and re-exports are followed, this
 * package's `macroName` export (the `service` / `layer` function it
 * declares)? Undefined when the checker cannot say: the alias leads nowhere
 * (the module does not resolve, so there is no declaration to compare).
 */
function isEffectMacroSymbol(
  checker: ts.TypeChecker,
  symbol: ts.Symbol,
  macroName: "service" | "layer"
): boolean | undefined {
  const target = aliasTarget(checker, symbol);
  const declarations = target.declarations ?? [];
  if (declarations.length === 0) return undefined;
  return (
    target.name === macroName &&
    declarations.some((d) => isEffectPackageFile(d.getSourceFile().fileName))
  );
}

/** What `localName` is bound to by this file's imports, if anything. */
function importBinding(
  sourceFile: ts.SourceFile,
  localName: string
): { module: string; exportName: string | "*" } | undefined {
  for (const stmt of sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const clause = stmt.importClause;
    if (!clause) continue;
    const module = stmt.moduleSpecifier.text;
    if (clause.name?.text === localName) return { module, exportName: "default" };
    const bindings = clause.namedBindings;
    if (!bindings) continue;
    if (ts.isNamespaceImport(bindings)) {
      if (bindings.name.text === localName) return { module, exportName: "*" };
    } else {
      for (const el of bindings.elements) {
        if (el.name.text === localName) {
          return { module, exportName: (el.propertyName ?? el.name).text };
        }
      }
    }
  }
  return undefined;
}

/**
 * Is `decorator` this package's `macroName` attribute (`@service`,
 * `@layer(...)`)?
 *
 * Decided as the transformer decides which macro a decorator names: the
 * decorator's identifier (or `ns.layer`'s member) is resolved through the
 * checker, aliases and re-exports followed, to the declaration it names, and
 * that must be this package's `service` / `layer` export. So a renamed import
 * (`layer as provide`), a local re-export (`export { layer } from
 * "@typesugar/effect"` in the project's own module) and an `export *` barrel
 * all count, and a same-named function the user declared does not.
 *
 * Only when the checker cannot resolve the name (a synthetic node, no
 * checker, a bare `@layer` the file does not import, an import from a module
 * that does not resolve) does the file's import syntax decide, as the
 * transformer's own fallback does: an import from `@typesugar/effect` under
 * the export name, or a bare name while the file imports the package.
 */
export function isEffectAttribute(
  decorator: ts.Decorator,
  macroName: "service" | "layer",
  checker: ts.TypeChecker | undefined
): boolean {
  const sourceFile = decorator.getSourceFile();
  const expr = ts.isCallExpression(decorator.expression)
    ? decorator.expression.expression
    : decorator.expression;
  const nameNode = ts.isPropertyAccessExpression(expr)
    ? expr.name
    : ts.isIdentifier(expr)
      ? expr
      : undefined;
  if (!nameNode) return false;

  if (checker && !isSyntheticNode(nameNode)) {
    let symbol: ts.Symbol | undefined;
    try {
      symbol = checker.getSymbolAtLocation(nameNode);
    } catch (e) {
      // Degrade to the import syntax below, but leave a visible trace.
      console.warn(
        `[typesugar] @${macroName}: resolving '${nameNode.text}' in ${sourceFile.fileName} ` +
          `failed (${e instanceof Error ? e.message : String(e)}); deciding by the file's imports`
      );
    }
    if (symbol) {
      const verdict = isEffectMacroSymbol(checker, symbol, macroName);
      if (verdict !== undefined) return verdict;
    }
  }

  if (ts.isPropertyAccessExpression(expr)) {
    if (!ts.isIdentifier(expr.expression)) return false;
    const ns = importBinding(sourceFile, expr.expression.text);
    return (
      ns !== undefined &&
      ns.exportName === "*" &&
      isEffectMacroModule(ns.module) &&
      expr.name.text === macroName
    );
  }
  if (!ts.isIdentifier(expr)) return false;
  const binding = importBinding(sourceFile, expr.text);
  if (binding) return isEffectMacroModule(binding.module) && binding.exportName === macroName;
  return expr.text === macroName && importsEffectMacros(sourceFile);
}

function decoratorsOf(node: ts.Node): readonly ts.Decorator[] {
  const modifiers = (node as { modifiers?: ts.NodeArray<ts.ModifierLike> }).modifiers;
  return modifiers?.filter(ts.isDecorator) ?? [];
}

// ---------------------------------------------------------------------------
// Services
// ---------------------------------------------------------------------------

function aliasTarget(checker: ts.TypeChecker, symbol: ts.Symbol): ts.Symbol {
  if (!(symbol.flags & ts.SymbolFlags.Alias)) return symbol;
  try {
    return checker.getAliasedSymbol(symbol) ?? symbol;
  } catch {
    return symbol;
  }
}

/** The symbol `name` means at `location`, through the checker's scope. */
function resolveNameInScope(
  checker: ts.TypeChecker,
  location: ts.Node,
  name: string
): ts.Symbol | undefined {
  const symbol = checker
    .getSymbolsInScope(location, ts.SymbolFlags.Type | ts.SymbolFlags.Value | ts.SymbolFlags.Alias)
    .find((s) => s.name === name);
  return symbol ? aliasTarget(checker, symbol) : undefined;
}

/**
 * The service a value-position reference names (`@layer(Database)`, an
 * entry of `requires: [...]`): the declaration it resolves to through the
 * checker. An `@service` interface is a type only (its value namespace is
 * generated by this pass), so a name the checker cannot resolve as a value is
 * looked up in the file's scope as a type.
 */
export function resolveServiceExpression(
  checker: ts.TypeChecker,
  expr: ts.Expression
): ts.Symbol | undefined {
  if (isSyntheticNode(expr)) return undefined;
  if (ts.isIdentifier(expr) || ts.isStringLiteral(expr)) {
    if (ts.isIdentifier(expr)) {
      const symbol = checker.getSymbolAtLocation(expr);
      if (symbol) return aliasTarget(checker, symbol);
    }
    return resolveNameInScope(checker, expr, expr.text);
  }
  if (ts.isPropertyAccessExpression(expr)) {
    const symbol = checker.getSymbolAtLocation(expr.name);
    return symbol ? aliasTarget(checker, symbol) : undefined;
  }
  return undefined;
}

/** The service a type reference names (`resolveLayer<Database>()`). */
export function resolveServiceTypeReference(
  checker: ts.TypeChecker,
  node: ts.TypeReferenceNode
): ts.Symbol | undefined {
  if (isSyntheticNode(node)) return undefined;
  const nameNode = ts.isQualifiedName(node.typeName) ? node.typeName.right : node.typeName;
  const symbol = checker.getSymbolAtLocation(nameNode);
  return symbol ? aliasTarget(checker, symbol) : undefined;
}

/** A service named in `R` of `resolveLayer<R>()` / `layerMake<R>()`. */
export interface ServiceReference {
  /** The service's declaration symbol; undefined when the name does not resolve. */
  readonly symbol: ts.Symbol | undefined;
  /** As written, for messages. */
  readonly text: string;
  readonly node: ts.TypeNode;
}

/** The services of a union (or intersection) of service type references. */
export function serviceReferencesOf(
  checker: ts.TypeChecker,
  typeNode: ts.TypeNode
): ServiceReference[] {
  const out: ServiceReference[] = [];
  const visit = (node: ts.TypeNode): void => {
    if (ts.isUnionTypeNode(node) || ts.isIntersectionTypeNode(node)) {
      node.types.forEach(visit);
    } else if (ts.isParenthesizedTypeNode(node)) {
      visit(node.type);
    } else if (ts.isTypeReferenceNode(node)) {
      const nameNode = ts.isQualifiedName(node.typeName) ? node.typeName.right : node.typeName;
      out.push({
        symbol: resolveServiceTypeReference(checker, node),
        text: nameNode.text,
        node,
      });
    }
  };
  visit(typeNode);
  return out;
}

/** Is `declaration` an interface carrying this package's `@service`? */
export function isServiceInterface(
  declaration: ts.Declaration,
  checker: ts.TypeChecker | undefined
): boolean {
  if (!ts.isInterfaceDeclaration(declaration)) return false;
  if (decoratorsOf(declaration).some((d) => isEffectAttribute(d, "service", checker))) return true;
  const sourceFile = declaration.getSourceFile();
  return (
    ts
      .getJSDocTags(declaration)
      .some((tag) => tag.tagName.text === "service" && isJSDocTagAtLineStart(tag)) &&
    importsEffectMacros(sourceFile)
  );
}

/** How a layer's code refers to the Context.Tag of the service it provides. */
export type ServiceTagForm =
  /** The service IS a tag value (a `Context.Tag` class or a tag const): use the reference itself. */
  | "value"
  /** An `@service` interface: its generated namespace's `Tag` (`Database.Tag`). */
  | "namespace-tag"
  /** Not a known service. */
  | "unknown";

/** How to reach `service`'s tag from a reference to it. */
export function serviceTagForm(checker: ts.TypeChecker, service: ts.Symbol): ServiceTagForm {
  if (service.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Variable)) return "value";
  if ((service.declarations ?? []).some((d) => isServiceInterface(d, checker))) {
    return "namespace-tag";
  }
  // A published (already transformed) @service: interface merged with a
  // namespace that exports `Tag`.
  if (service.exports?.has("Tag" as ts.__String)) return "namespace-tag";
  return "unknown";
}

/**
 * The identity of a service: its first declaration node. Not the
 * `ts.Symbol` object, because one declaration can be reached through
 * different symbol objects (a module's local symbol and its export symbol,
 * a merged symbol), which would make the same service look like two.
 */
export function serviceKey(service: ts.Symbol): ts.Node | ts.Symbol {
  return service.declarations?.[0] ?? service;
}

/**
 * Display names for services, unique within one resolution: a service's own
 * name, or `Name (file)` when two different declarations share a name. The
 * graph code works on these strings; identity decides which string a
 * service gets.
 */
export class ServiceIds {
  private readonly ids = new Map<ts.Node | ts.Symbol | string, string>();
  private readonly taken = new Set<string>();

  /** The id of a resolved service, or of an unresolved name (`text`). */
  id(service: ts.Symbol | undefined, text: string): string {
    const key = service ? serviceKey(service) : `\0unresolved:${text}`;
    const existing = this.ids.get(key);
    if (existing) return existing;
    let id = service ? service.name : text;
    if (this.taken.has(id) && service) {
      const file = service.declarations?.[0]?.getSourceFile().fileName ?? "?";
      id = `${service.name} (${file})`;
    }
    this.taken.add(id);
    this.ids.set(key, id);
    return id;
  }
}

// ---------------------------------------------------------------------------
// Layers
// ---------------------------------------------------------------------------

/** An `@layer` const, derived from its declaration. */
export interface LayerDeclaration {
  readonly declaration: ts.VariableDeclaration;
  /** The const's own name (in its declaring file). */
  readonly name: string;
  /** The service the first decorator argument resolves to. */
  readonly provides: ts.Symbol | undefined;
  /** The first decorator argument as written, for messages. */
  readonly providesText: string;
  /** `requires: [...]`, resolved; `symbol` is undefined for a name that does not resolve. */
  readonly requires: readonly { symbol: ts.Symbol | undefined; text: string }[];
  readonly layerType: "succeed" | "effect" | "scoped";
}

/**
 * Detect the layer type from the initializer expression (syntax only).
 * - Object literal → Layer.succeed (sync)
 * - Effect.acquireRelease / scoped / bracket → Layer.scoped (resource)
 * - anything else (Effect.gen, Effect.map, …) → Layer.effect
 */
export function detectLayerType(initializer: ts.Expression): "succeed" | "effect" | "scoped" {
  if (ts.isObjectLiteralExpression(initializer)) return "succeed";
  if (ts.isCallExpression(initializer) && ts.isPropertyAccessExpression(initializer.expression)) {
    const callee = initializer.expression;
    const methodName = callee.name.text;
    const objName = ts.isIdentifier(callee.expression) ? callee.expression.text : "";
    if (
      objName === "Effect" &&
      (methodName.includes("acquire") || methodName === "scoped" || methodName === "bracket")
    ) {
      return "scoped";
    }
  }
  return "effect";
}

/** The `@layer` decorator on a const's statement, if it has one. */
export function layerDecoratorOf(
  declaration: ts.VariableDeclaration,
  checker: ts.TypeChecker | undefined
): ts.Decorator | undefined {
  const list = declaration.parent;
  if (!list || !ts.isVariableDeclarationList(list) || list.declarations.length !== 1) {
    return undefined;
  }
  const statement = list.parent;
  if (!statement || !ts.isVariableStatement(statement)) return undefined;
  return decoratorsOf(statement).find((d) => isEffectAttribute(d, "layer", checker));
}

/** `@layer(Service, { requires: [A, B] })` → its argument expressions. */
export function parseLayerDecoratorArgs(
  args: readonly ts.Expression[]
): { service: ts.Expression; requires: ts.Expression[] } | undefined {
  const service = args[0];
  if (
    !service ||
    !(
      ts.isIdentifier(service) ||
      ts.isStringLiteral(service) ||
      ts.isPropertyAccessExpression(service)
    )
  ) {
    return undefined;
  }
  const requires: ts.Expression[] = [];
  const options = args[1];
  if (options && ts.isObjectLiteralExpression(options)) {
    for (const prop of options.properties) {
      if (
        ts.isPropertyAssignment(prop) &&
        ts.isIdentifier(prop.name) &&
        prop.name.text === "requires" &&
        ts.isArrayLiteralExpression(prop.initializer)
      ) {
        for (const el of prop.initializer.elements) {
          if (ts.isIdentifier(el) || ts.isStringLiteral(el) || ts.isPropertyAccessExpression(el)) {
            requires.push(el);
          }
        }
      }
    }
  }
  return { service, requires };
}

function referenceText(expr: ts.Expression): string {
  if (ts.isIdentifier(expr) || ts.isStringLiteral(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  return "?";
}

function deriveLayer(
  declaration: ts.VariableDeclaration,
  checker: ts.TypeChecker
): LayerDeclaration | undefined {
  if (!ts.isIdentifier(declaration.name) || !declaration.initializer) return undefined;
  const decorator = layerDecoratorOf(declaration, checker);
  if (!decorator || !ts.isCallExpression(decorator.expression)) return undefined;
  const parsed = parseLayerDecoratorArgs(decorator.expression.arguments);
  if (!parsed) return undefined;
  return {
    declaration,
    name: declaration.name.text,
    provides: resolveServiceExpression(checker, parsed.service),
    providesText: referenceText(parsed.service),
    requires: parsed.requires.map((r) => ({
      symbol: resolveServiceExpression(checker, r),
      text: referenceText(r),
    })),
    layerType: detectLayerType(declaration.initializer),
  };
}

interface ProgramLayers {
  readonly byDeclaration: Map<ts.VariableDeclaration, LayerDeclaration | null>;
  all?: readonly LayerDeclaration[];
}

const programLayers = new WeakMap<ts.Program, ProgramLayers>();

function cacheFor(program: ts.Program): ProgramLayers {
  let cache = programLayers.get(program);
  if (!cache) {
    cache = { byDeclaration: new Map() };
    programLayers.set(program, cache);
  }
  return cache;
}

/** The layer `declaration` declares, if it is an `@layer` const. Cached per program. */
export function getLayerDeclaration(
  program: ts.Program,
  declaration: ts.VariableDeclaration
): LayerDeclaration | undefined {
  const cache = cacheFor(program);
  let entry = cache.byDeclaration.get(declaration);
  if (entry === undefined) {
    entry = deriveLayer(declaration, program.getTypeChecker()) ?? null;
    cache.byDeclaration.set(declaration, entry);
  }
  return entry ?? undefined;
}

/**
 * Every `@layer` const in `program`'s own source files (top level), in
 * program file order. Built once per program, on first use.
 */
export function getProgramLayers(program: ts.Program): readonly LayerDeclaration[] {
  const cache = cacheFor(program);
  if (cache.all) return cache.all;
  const all: LayerDeclaration[] = [];
  for (const sourceFile of program.getSourceFiles()) {
    if (sourceFile.isDeclarationFile || program.isSourceFileFromExternalLibrary(sourceFile)) {
      continue;
    }
    // No import-syntax prefilter: the decorator may come through a re-export
    // or a barrel (isEffectAttribute resolves it through the checker), and
    // decorated variable statements are rare enough to check them all.
    for (const stmt of sourceFile.statements) {
      if (!ts.isVariableStatement(stmt) || decoratorsOf(stmt).length === 0) continue;
      for (const declaration of stmt.declarationList.declarations) {
        const entry = getLayerDeclaration(program, declaration);
        if (entry) all.push(entry);
      }
    }
  }
  cache.all = all;
  return all;
}

/**
 * The names under which value declarations are in scope at `location`:
 * declaration → the access path that reaches it here (`["dbLive"]`,
 * `["A", "databaseLive"]`). A layer from
 * another file is usable here only through such a binding: an import,
 * possibly renamed (`dbLive`), or a member of a namespace import of a
 * project module (`A.databaseLive`). Its own name in its declaring file
 * means nothing here.
 */
export function valueBindingsInScope(
  checker: ts.TypeChecker,
  location: ts.Node
): Map<ts.Declaration, readonly string[]> {
  const out = new Map<ts.Declaration, readonly string[]>();
  const symbols = checker.getSymbolsInScope(location, ts.SymbolFlags.Value | ts.SymbolFlags.Alias);
  const namespaces: { local: string; module: ts.Symbol }[] = [];
  for (const local of symbols) {
    const target = aliasTarget(checker, local);
    for (const d of target.declarations ?? []) {
      if (!out.has(d)) out.set(d, [local.name]);
    }
    // `import * as A from "./db.js"`: the module's own exports are reachable
    // as `A.<export>`. Only project source modules (where `@layer` consts
    // live), not declaration files.
    const moduleFile = target.valueDeclaration;
    if (
      local.flags & ts.SymbolFlags.Alias &&
      moduleFile &&
      ts.isSourceFile(moduleFile) &&
      !moduleFile.isDeclarationFile
    ) {
      namespaces.push({ local: local.name, module: target });
    }
  }
  for (const { local, module } of namespaces) {
    for (const exported of checker.getExportsOfModule(module)) {
      for (const d of aliasTarget(checker, exported).declarations ?? []) {
        if (!out.has(d)) out.set(d, [local, exported.name]);
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Layer values typed Layer<ROut, E, RIn>
// ---------------------------------------------------------------------------

/** Is `symbol` effect's `Layer` interface (by its declaring module, not its printed name)? */
function isEffectLayerSymbol(symbol: ts.Symbol): boolean {
  if (symbol.name !== "Layer") return false;
  return (symbol.declarations ?? []).some((d) =>
    /[\\/]node_modules[\\/]effect[\\/]/.test(d.getSourceFile().fileName)
  );
}

function servicesOfType(type: ts.Type): ts.Symbol[] | undefined {
  if (type.flags & ts.TypeFlags.Never) return [];
  const members = type.isUnion() ? type.types : [type];
  const out: ts.Symbol[] = [];
  for (const member of members) {
    const symbol = member.aliasSymbol ?? member.getSymbol();
    if (!symbol) return undefined;
    out.push(symbol);
  }
  return out;
}

/**
 * What a `Layer<ROut, E, RIn>`-typed value provides and requires, by the
 * declarations of its type arguments. Undefined when the type is not
 * effect's `Layer`.
 */
export function layerTypeServices(
  checker: ts.TypeChecker,
  type: ts.Type
): { provides: ts.Symbol[]; requires: ts.Symbol[] } | undefined {
  const symbol = type.aliasSymbol ?? type.getSymbol();
  if (!symbol || !isEffectLayerSymbol(aliasTarget(checker, symbol))) return undefined;
  const args = type.aliasSymbol
    ? (type.aliasTypeArguments ?? [])
    : checker.getTypeArguments(type as ts.TypeReference);
  if (args.length < 1) return undefined;
  const provides = servicesOfType(args[0]);
  const requires = args.length >= 3 ? servicesOfType(args[2]) : [];
  if (!provides || !requires) return undefined;
  return { provides, requires };
}
