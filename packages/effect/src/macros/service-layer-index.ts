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
 * - A **layer** is a `const` initialized with `layer<Service, [Requires]>(impl)`,
 *   or one with a `@layer(Service, { requires })` decorator, where `layer`
 *   resolves (through the file's imports) to this package's `layer`. Its entry
 *   is derived from that declaration on demand and cached per `ts.Program`
 *   ({@link getProgramLayers}, {@link getLayerDeclaration}). What it provides
 *   and requires is read from the names the user wrote, never from an inferred
 *   type: the implementation uses the tags `@service` generates, which this
 *   Program does not have.
 *
 * Shape (CLAUDE.md "Resolving things a macro just generated"): derive from
 * the declaration and cache by identity. Nothing is written while a defining
 * file expands, so the answer does not depend on which file the transformer
 * visits first, and a re-transformed file (watch mode, language service)
 * never sees entries from its earlier source: each edit is a new Program.
 * It is safe because nothing read here is synthesized by a pass: the
 * decorators and calls, the declarations they sit on and the files' imports are
 * all in the source before any pass starts.
 *
 * @module
 */

import * as ts from "typescript";
import { isJSDocTagAtLineStart, isSyntheticNode } from "@typesugar/core";

// ---------------------------------------------------------------------------
// Which reference is this package's macro: decided through the checker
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

/** Is `decorator` this package's `macroName` attribute (`@service`, `@layer(...)`)? */
export function isEffectAttribute(
  decorator: ts.Decorator,
  macroName: "service" | "layer",
  checker: ts.TypeChecker | undefined
): boolean {
  const expr = ts.isCallExpression(decorator.expression)
    ? decorator.expression.expression
    : decorator.expression;
  return isEffectMacroReference(expr, macroName, checker);
}

/**
 * Does `expr` (what a decorator names, or a call's callee) name this package's
 * `macroName`?
 *
 * Decided as the transformer decides which macro a name means: the
 * identifier (or `ns.layer`'s member) is resolved through the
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
function isEffectMacroReference(
  expr: ts.Expression,
  macroName: "service" | "layer",
  checker: ts.TypeChecker | undefined
): boolean {
  const sourceFile = expr.getSourceFile();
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
        `[typesugar] ${macroName}: resolving '${nameNode.text}' in ${sourceFile.fileName} ` +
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

/**
 * The service a tag stands for. Effect knows a service by its tag's
 * identifier: a `Context.Tag` class normally identifies as itself, but
 * `Context.GenericTag<Clock>("Clock")` identifies as `Clock`, and the class
 * `@service` generates (seen in a published package) as its interface. So a
 * layer built on the tag provides the declaration that `R` names. Anything
 * that is not a tag, or whose identifier has no declaration, is itself.
 */
function serviceOfTag(checker: ts.TypeChecker, symbol: ts.Symbol): ts.Symbol {
  const identifier = tagIdentifier(checker, symbol);
  const named = identifier?.aliasSymbol ?? identifier?.getSymbol();
  // An anonymous object type has a symbol (`__type`) but names nothing.
  if (!named || named.flags & (ts.SymbolFlags.TypeLiteral | ts.SymbolFlags.ObjectLiteral)) {
    return symbol;
  }
  return named;
}

/** The identifier type of the effect tag that is `symbol`'s value; undefined if it is not a tag. */
export function tagIdentifier(checker: ts.TypeChecker, symbol: ts.Symbol): ts.Type | undefined {
  const declaration = symbol.valueDeclaration;
  if (!declaration || !(symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Variable))) {
    return undefined;
  }
  const property = checker.getTypeOfSymbolAtLocation(symbol, declaration).getProperty("Identifier");
  return property && isDeclaredByEffect(property)
    ? checker.getTypeOfSymbolAtLocation(property, declaration)
    : undefined;
}

/** Is `symbol` declared in the `effect` package? */
function isDeclaredByEffect(symbol: ts.Symbol): boolean {
  return (symbol.declarations ?? []).some((d) =>
    /[\\/]node_modules[\\/]effect[\\/]/.test(d.getSourceFile().fileName)
  );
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
      const symbol = resolveServiceTypeReference(checker, node);
      out.push({
        symbol: symbol && serviceOfTag(checker, symbol),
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

/** What a layer says it provides and requires. */
export interface LayerServices {
  /** The service the first type argument (or decorator argument) resolves to. */
  readonly provides: ts.Symbol | undefined;
  /** That service as written, for messages. */
  readonly providesText: string;
  /** The required services, resolved; `symbol` is undefined for a name that does not resolve. */
  readonly requires: readonly { symbol: ts.Symbol | undefined; text: string }[];
  readonly layerType: "succeed" | "effect" | "scoped";
}

/** A layer const (`layer<…>(…)` or `@layer(…)`), derived from its declaration. */
export interface LayerDeclaration extends LayerServices {
  readonly declaration: ts.VariableDeclaration;
  /** The const's own name (in its declaring file). */
  readonly name: string;
}

/** `expr` without parentheses, casts, `satisfies` and `!`. */
function unwrapExpression(expr: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(expr) ||
    ts.isAssertionExpression(expr) ||
    ts.isSatisfiesExpression(expr) ||
    ts.isNonNullExpression(expr)
  ) {
    expr = expr.expression;
  }
  return expr;
}

/**
 * Which `Layer` constructor fits an implementation:
 * - an object literal, or a value that is not an Effect → `Layer.succeed`
 * - `Effect.acquireRelease(…)` / `scoped` / `bracket`, or an Effect that needs
 *   a `Scope` → `Layer.scoped`
 * - any other Effect (`Effect.gen`, `Effect.map`, …) → `Layer.effect`
 *
 * The syntax decides where it can. The rest asks the checker about the
 * initializer as the user wrote it. Where the type is not known (it depends on
 * a tag that `@service` generates in this pass) the implementation is an
 * Effect, as an object literal has already been recognised.
 */
export function detectLayerType(
  initializer: ts.Expression,
  checker: ts.TypeChecker | undefined
): "succeed" | "effect" | "scoped" {
  const expr = unwrapExpression(initializer);
  if (ts.isObjectLiteralExpression(expr)) return "succeed";
  if (ts.isCallExpression(expr) && ts.isPropertyAccessExpression(expr.expression)) {
    const callee = expr.expression;
    const methodName = callee.name.text;
    const objName = ts.isIdentifier(callee.expression) ? callee.expression.text : "";
    if (
      objName === "Effect" &&
      (methodName.includes("acquire") || methodName === "scoped" || methodName === "bracket")
    ) {
      return "scoped";
    }
  }
  if (!checker || isSyntheticNode(expr)) return "effect";
  const type = checker.getTypeAtLocation(expr);
  if (!isUnknownType(type) && !unionMembers(type).some((t) => effectVariance(checker, t, expr))) {
    return "succeed";
  }
  return needsScope(checker, expr) ? "scoped" : "effect";
}

/** Can `initializer` be either an Effect or a plain value (`cond ? { … } : Effect.gen(…)`)? */
export function isEffectOrValue(checker: ts.TypeChecker, initializer: ts.Expression): boolean {
  const expr = unwrapExpression(initializer);
  if (isSyntheticNode(expr)) return false;
  const members = unionMembers(checker.getTypeAtLocation(expr));
  const effects = members.filter((t) => effectVariance(checker, t, expr)).length;
  return effects > 0 && effects < members.length;
}

function isUnknownType(type: ts.Type): boolean {
  return (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never)) !== 0;
}

function unionMembers(type: ts.Type): readonly ts.Type[] {
  return type.isUnion() ? type.types : [type];
}

/** The type of effect's `[EffectTypeId]` member, which every Effect has; undefined for other values. */
function effectVariance(
  checker: ts.TypeChecker,
  type: ts.Type,
  location: ts.Node
): ts.Type | undefined {
  // TypeScript escapes a unique-symbol key as `__@<name>@<id>`.
  const property = type
    .getProperties()
    .find((p) => String(p.escapedName).startsWith("__@EffectTypeId@") && isDeclaredByEffect(p));
  return property && checker.getTypeOfSymbolAtLocation(property, location);
}

/**
 * Does running `node` need a `Scope`? Where the requirements of an Effect are
 * not known (one of its services is a tag `@service` generates in this pass),
 * the Effects inside it are asked. That can only err towards `Layer.scoped`,
 * which runs an Effect without resources as `Layer.effect` does.
 */
function needsScope(checker: ts.TypeChecker, node: ts.Node): boolean {
  if (ts.isTypeNode(node)) return false;
  if (ts.isExpression(node)) {
    const variances = unionMembers(checker.getTypeAtLocation(node)).flatMap(
      (t) => effectVariance(checker, t, node) ?? []
    );
    const required = variances.flatMap((variance) => {
      const r = variance.getProperty("_R");
      const signature = r && checker.getTypeOfSymbolAtLocation(r, node).getCallSignatures()[0];
      return signature ? unionMembers(signature.getReturnType()) : [];
    });
    if (
      required.some((t) => {
        const symbol = t.getSymbol();
        return symbol?.name === "Scope" && isDeclaredByEffect(symbol);
      })
    ) {
      return true;
    }
    const known = required.every((t) => !(t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)));
    if (required.length > 0 && known) return false;
  }
  return ts.forEachChild(node, (child) => needsScope(checker, child) || undefined) ?? false;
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

/** The `layer<…>(…)` call that `initializer` is, under any cast; undefined for anything else. */
export function layerCallOf(
  initializer: ts.Expression,
  checker: ts.TypeChecker | undefined
): ts.CallExpression | undefined {
  const call = unwrapExpression(initializer);
  // The type arguments tell it from the decorator's call, and spare the
  // checker every other call in the program.
  if (!ts.isCallExpression(call) || !call.typeArguments?.length) return undefined;
  return isEffectMacroReference(call.expression, "layer", checker) ? call : undefined;
}

/** A service named by a type argument of `layer<…>(…)`. */
export interface NamedService {
  /** The service's declaration symbol; undefined when the name does not resolve. */
  readonly symbol: ts.Symbol | undefined;
  /** As written, for messages. */
  readonly text: string;
}

/** What the type arguments of `layer<Service, [Requires], Error>(…)` say. */
export interface LayerCallServices {
  /** The name in the first type argument (`UserRepo`, `typeof Clock`); undefined for another kind of type. */
  readonly service: ts.TypeReferenceNode | ts.TypeQueryNode | undefined;
  readonly requires: readonly NamedService[];
  /** The parts of the second type argument that name no service. */
  readonly unreadable: readonly ts.TypeNode[];
}

/** Read `layer<Service, [Requires], Error>(…)`: names only, nothing inferred. */
export function parseLayerCall(
  checker: ts.TypeChecker,
  call: ts.CallExpression
): LayerCallServices {
  const [serviceNode, requiresNode] = call.typeArguments ?? [];
  const service = serviceNode && skipTypeParentheses(serviceNode);
  const requires: NamedService[] = [];
  const unreadable: ts.TypeNode[] = [];
  if (requiresNode) readRequires(checker, requiresNode, requires, unreadable);
  return {
    service:
      service && (ts.isTypeReferenceNode(service) || ts.isTypeQueryNode(service))
        ? service
        : undefined,
    requires,
    unreadable,
  };
}

function skipTypeParentheses(node: ts.TypeNode): ts.TypeNode {
  return ts.isParenthesizedTypeNode(node) ? skipTypeParentheses(node.type) : node;
}

/** `[A, typeof B]`, also behind an alias (`type Deps = [A, typeof B]`) or spread (`[...Deps, C]`). */
function readRequires(
  checker: ts.TypeChecker,
  node: ts.TypeNode,
  out: NamedService[],
  unreadable: ts.TypeNode[],
  seen: ReadonlySet<ts.Node> = new Set()
): void {
  const list = skipTypeParentheses(node);
  if (ts.isTypeOperatorNode(list) && list.operator === ts.SyntaxKind.ReadonlyKeyword) {
    return readRequires(checker, list.type, out, unreadable, seen);
  }
  if (ts.isTupleTypeNode(list)) {
    for (const element of list.elements) {
      const type = ts.isNamedTupleMember(element) ? element.type : element;
      if (ts.isRestTypeNode(type)) readRequires(checker, type.type, out, unreadable, seen);
      else readServices(checker, type, out, unreadable, seen);
    }
    return;
  }
  const alias = typeAliasOf(checker, list);
  if (alias && !seen.has(alias)) {
    return readRequires(checker, alias.type, out, unreadable, new Set([...seen, alias]));
  }
  unreadable.push(node);
}

/** One element of the list: a service, or a union of them, possibly behind an alias. */
function readServices(
  checker: ts.TypeChecker,
  node: ts.TypeNode,
  out: NamedService[],
  unreadable: ts.TypeNode[],
  seen: ReadonlySet<ts.Node>
): void {
  const type = skipTypeParentheses(node);
  if (ts.isUnionTypeNode(type)) {
    for (const member of type.types) readServices(checker, member, out, unreadable, seen);
    return;
  }
  const alias = typeAliasOf(checker, type);
  if (alias && !seen.has(alias)) {
    return readServices(checker, alias.type, out, unreadable, new Set([...seen, alias]));
  }
  if (!ts.isTypeReferenceNode(type) && !ts.isTypeQueryNode(type)) {
    unreadable.push(node);
    return;
  }
  const symbol = resolveServiceName(checker, type);
  out.push({ symbol: symbol && serviceOfTag(checker, symbol), text: serviceNameText(type) });
}

/** The alias `node` refers to, when it names only a type (not `type X = …; const X = GenericTag<X>()`). */
function typeAliasOf(
  checker: ts.TypeChecker,
  node: ts.TypeNode
): ts.TypeAliasDeclaration | undefined {
  if (!ts.isTypeReferenceNode(node) || node.typeArguments) return undefined;
  const symbol = resolveServiceTypeReference(checker, node);
  if (!symbol || symbol.flags & ts.SymbolFlags.Value) return undefined;
  return symbol.declarations?.find(ts.isTypeAliasDeclaration);
}

/** The declaration that `UserRepo` or `typeof Clock` names, before {@link serviceOfTag}. */
export function resolveServiceName(
  checker: ts.TypeChecker,
  node: ts.TypeReferenceNode | ts.TypeQueryNode
): ts.Symbol | undefined {
  if (ts.isTypeReferenceNode(node)) return resolveServiceTypeReference(checker, node);
  if (isSyntheticNode(node)) return undefined;
  const name = ts.isQualifiedName(node.exprName) ? node.exprName.right : node.exprName;
  const symbol = checker.getSymbolAtLocation(name);
  return symbol ? aliasTarget(checker, symbol) : undefined;
}

export function serviceNameText(node: ts.TypeReferenceNode | ts.TypeQueryNode): string {
  const name = ts.isTypeReferenceNode(node) ? node.typeName : node.exprName;
  return ts.isQualifiedName(name) ? name.right.text : name.text;
}

/** The service's name in a decorator argument. */
export function referenceText(expr: ts.Expression): string {
  if (ts.isIdentifier(expr) || ts.isStringLiteral(expr)) return expr.text;
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  return "?";
}

/** What the `layer<…>(…)` call that `expr` is (under any cast) provides and requires. */
export function layerServicesOfCall(
  checker: ts.TypeChecker,
  expr: ts.Expression
): LayerServices | undefined {
  const call = layerCallOf(expr, checker);
  if (!call) return undefined;
  const { service, requires } = parseLayerCall(checker, call);
  if (!service) return undefined;
  const symbol = resolveServiceName(checker, service);
  return {
    provides: symbol && serviceOfTag(checker, symbol),
    providesText: serviceNameText(service),
    requires,
    layerType: call.arguments[0] ? detectLayerType(call.arguments[0], checker) : "effect",
  };
}

function deriveLayer(
  declaration: ts.VariableDeclaration,
  checker: ts.TypeChecker
): LayerDeclaration | undefined {
  if (!ts.isIdentifier(declaration.name) || !declaration.initializer) return undefined;
  const name = declaration.name.text;
  const decorator = layerDecoratorOf(declaration, checker);
  if (!decorator) {
    const services = layerServicesOfCall(checker, declaration.initializer);
    return services && { declaration, name, ...services };
  }
  if (!ts.isCallExpression(decorator.expression)) return undefined;
  const parsed = parseLayerDecoratorArgs(decorator.expression.arguments);
  if (!parsed) return undefined;
  const serviceOf = (expr: ts.Expression): ts.Symbol | undefined => {
    const symbol = resolveServiceExpression(checker, expr);
    return symbol && serviceOfTag(checker, symbol);
  };
  return {
    declaration,
    name,
    provides: serviceOf(parsed.service),
    providesText: referenceText(parsed.service),
    requires: parsed.requires.map((r) => ({ symbol: serviceOf(r), text: referenceText(r) })),
    layerType: detectLayerType(declaration.initializer, checker),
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

/** The layer `declaration` declares, if it is a layer const. Cached per program. */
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
 * Every layer const in `program`'s own source files (top level), in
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
    // No import-syntax prefilter: `layer` may come through a re-export or a
    // barrel (isEffectMacroReference resolves it through the checker), and
    // decorated consts and calls with type arguments are rare enough to check
    // them all.
    for (const stmt of sourceFile.statements) {
      if (!ts.isVariableStatement(stmt)) continue;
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
    // as `A.<export>`. Only project source modules (where layer consts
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
  return symbol.name === "Layer" && isDeclaredByEffect(symbol);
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
