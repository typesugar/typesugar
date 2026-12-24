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
 *   `Database` interfaces in different modules are two services). A type that
 *   only identifies a tag (`Clock`, given `const ClockTag =
 *   Context.GenericTag<Clock>("Clock")`) stands for that tag, found among the
 *   services of the layers at hand ({@link ServiceIds}).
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
import { isJSDocTagAtLineStart, isSyntheticNode, isProjectSource } from "@typesugar/core";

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

/** What `symbol` stands for, through imports and `export { … }`. */
export function aliasTarget(checker: ts.TypeChecker, symbol: ts.Symbol): ts.Symbol {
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
  // For an exported declaration of this file, the scope has a stand-in without
  // the type: `getExportSymbolOfSymbol` gives the declaration's own symbol.
  return symbol && aliasTarget(checker, checker.getExportSymbolOfSymbol(symbol));
}

/**
 * The service a value-position reference names (`@layer(Database)`, an
 * entry of `requires: [...]`): the declaration it resolves to through the
 * checker. An `@service` interface is a type only (its value namespace is
 * generated by this pass), so a name that is no value of this file's is looked
 * up in its scope as a type too. The nearest declaration is meant: `interface
 * Cache` here, and not the browser's global `Cache`, a value.
 */
export function resolveServiceExpression(
  checker: ts.TypeChecker,
  expr: ts.Expression
): ts.Symbol | undefined {
  if (isSyntheticNode(expr)) return undefined;
  if (ts.isIdentifier(expr) || ts.isStringLiteral(expr)) {
    if (ts.isIdentifier(expr)) {
      const symbol = checker.getSymbolAtLocation(expr);
      const file = expr.getSourceFile();
      if (symbol?.declarations?.some((d) => d.getSourceFile() === file)) {
        return aliasTarget(checker, symbol);
      }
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

/** A service, as `R`, a list of requirements or a layer names it. */
export interface ServiceReference {
  /** The declaration: a tag, an `@service` interface or a type; undefined when the name does not resolve. */
  readonly symbol: ts.Symbol | undefined;
  /** As written, for messages. */
  readonly text: string;
  /** What `R` calls the service: a tag's identifier, or the type named. Undefined when it is not known. */
  readonly type: ts.Type | undefined;
  /** Is `symbol` one particular tag, or an `@service` interface (which has one)? */
  readonly isTag: boolean;
}

/**
 * The service that `symbol`, named as `text`, is. A tag is itself: two tags
 * can share an identifier (`GenericTag<Pool>("Primary")` and
 * `GenericTag<Pool>("Replica")`). Only the class `@service` generated, seen in
 * a published package, is its interface.
 */
function serviceReference(
  checker: ts.TypeChecker,
  symbol: ts.Symbol | undefined,
  text: string,
  type?: ts.Type
): ServiceReference {
  const known = type && !isUnknownType(type) ? type : undefined;
  if (!symbol) return { symbol, text, type: known, isTag: false };
  const identifier = tagIdentifier(checker, symbol);
  if (!identifier) {
    const isTag = serviceTagForm(checker, symbol) === "namespace-tag";
    if (isTag || known) return { symbol, text, type: known, isTag };
    // A decorator argument has a name and no type (`requires: [Clock]`, where
    // `Clock` is only what `ClockTag` identifies as): the type of that name.
    // A generic one has none without its type arguments.
    const declared = checker.getDeclaredTypeOfSymbol(symbol);
    const isType = !isUnknownType(declared) && !isGeneric(symbol);
    return { symbol, text, type: isType ? declared : undefined, isTag };
  }
  const named = identifier.getSymbol();
  const generated = named?.exports?.get("Tag" as ts.__String);
  const isGenerated =
    generated !== undefined &&
    checker.getTypeOfSymbol(generated) === checker.getTypeOfSymbol(symbol);
  return {
    symbol: isGenerated ? named : symbol,
    text,
    type: isUnknownType(identifier) ? undefined : identifier,
    isTag: true,
  };
}

/** Is `symbol` an interface, class or type alias with type parameters? */
function isGeneric(symbol: ts.Symbol): boolean {
  return (symbol.declarations ?? []).some(
    (d) =>
      (ts.isInterfaceDeclaration(d) || ts.isClassLike(d) || ts.isTypeAliasDeclaration(d)) &&
      d.typeParameters !== undefined
  );
}

/** The identifier type of the effect tag that is `symbol`'s value; undefined if it is not a tag. */
export function tagIdentifier(checker: ts.TypeChecker, symbol: ts.Symbol): ts.Type | undefined {
  return tagMember(checker, symbol, "_Identifier");
}

/**
 * What a tag is declared as. Not a property (`Tags.Clock`): every object that a
 * factory makes shares the declaration of its property, so the declaration does
 * not say which tag is meant ({@link tagPropertyError}).
 */
const TAG_VALUE = ts.SymbolFlags.Class | ts.SymbolFlags.Variable;

/** `Id` or `Value` of the `Context.Tag<Id, Value>` that is `symbol`'s value. */
function tagMember(
  checker: ts.TypeChecker,
  symbol: ts.Symbol,
  member: "_Identifier" | "_Service"
): ts.Type | undefined {
  const declaration = symbol.valueDeclaration;
  if (!declaration || !(symbol.flags & TAG_VALUE)) return undefined;
  // Every effect 3 has this member; the `Identifier` property came in 3.6.
  const tag = tagVariance(checker, symbol);
  const variance = tag?.getProperty(member);
  return (
    variance &&
    checker.getTypeOfSymbolAtLocation(variance, declaration).getCallSignatures()[0]?.getReturnType()
  );
}

/** The type of effect's `[TagTypeId]` member, which every tag has, on the value of `symbol`. */
function tagVariance(checker: ts.TypeChecker, symbol: ts.Symbol): ts.Type | undefined {
  return effectSymbolMember(checker, checker.getTypeOfSymbol(symbol), "TagTypeId");
}

/**
 * The error for a reference to a tag that is a property (`Tags.Clock`, `typeof
 * Tags.Clock`); undefined for any other. A member of a namespace, or of an
 * `import * as Tags`, is an export and not a property.
 */
export function tagPropertyError(
  checker: ts.TypeChecker,
  node: ts.Expression | ts.TypeNode
): string | undefined {
  const reference = ts.isTypeNode(node) ? skipTypeParentheses(node) : node;
  let symbol: ts.Symbol | undefined;
  if (ts.isTypeQueryNode(reference)) symbol = resolveServiceName(checker, reference);
  else if (!ts.isTypeNode(reference)) symbol = resolveServiceExpression(checker, reference);
  if (!symbol || !(symbol.flags & (ts.SymbolFlags.Property | ts.SymbolFlags.Accessor))) return;
  if (!tagVariance(checker, symbol)) return;
  const path = (ts.isTypeQueryNode(reference) ? reference.exprName : reference).getText();
  return (
    `'${path}' is a property, which does not say which tag it is. Give the tag a const of ` +
    `its own (const ${symbol.name} = …) and name that.`
  );
}

/** The type of the member of `type` whose key is effect's unique symbol `key`. */
function effectSymbolMember(
  checker: ts.TypeChecker,
  type: ts.Type,
  key: "TagTypeId" | "EffectTypeId"
): ts.Type | undefined {
  // TypeScript escapes a unique-symbol key as `__@<name>@<id>`.
  const property = type
    .getProperties()
    .find((p) => String(p.escapedName).startsWith(`__@${key}@`) && isDeclaredByEffect(p));
  return property && checker.getTypeOfSymbol(property);
}

/** What the implementation of `service` has to be; undefined when it is not known. */
export function serviceShape(checker: ts.TypeChecker, service: ts.Symbol): ts.Type | undefined {
  return tagMember(checker, service, "_Service") ?? checker.getDeclaredTypeOfSymbol(service);
}

/** Is `symbol` declared in the `effect` package? */
function isDeclaredByEffect(symbol: ts.Symbol): boolean {
  return (symbol.declarations ?? []).some((d) =>
    /[\\/]node_modules[\\/]effect[\\/]/.test(d.getSourceFile().fileName)
  );
}

/** The services a type argument names. */
export interface NamedServices {
  readonly services: readonly ServiceReference[];
  /** The parts of it that name no service. */
  readonly unreadable: readonly ts.TypeNode[];
}

/**
 * The services in `R` of `resolveLayer<R>()` / `layerMake<R>()`: a name, `typeof`
 * a tag, or a union (or intersection) of them, possibly behind an alias.
 */
export function serviceReferencesOf(checker: ts.TypeChecker, typeNode: ts.TypeNode): NamedServices {
  const services: ServiceReference[] = [];
  const unreadable: ts.TypeNode[] = [];
  readServices(checker, typeNode, services, unreadable, new Set());
  return { services, unreadable };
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
  /** The service IS a tag value (a `Context.Tag` class, or a tag const): use the reference itself. */
  | "value"
  /** An `@service` interface: its generated namespace's `Tag` (`Database.Tag`). */
  | "namespace-tag"
  /** Not a known service. */
  | "unknown";

/** How to reach `service`'s tag from a reference to it. */
export function serviceTagForm(checker: ts.TypeChecker, service: ts.Symbol): ServiceTagForm {
  if (service.flags & TAG_VALUE) return "value";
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
 * Names for services, unique within one resolution: a service's own name, or
 * `Name (file)` when two different declarations share a name. The graph code
 * works on these strings; identity decides which string a service gets.
 *
 * A reference that names no tag (`resolveLayer<Clock>()` where `Clock` is only
 * what `ClockTag` identifies as, or the `ROut` of a layer typed by effect) is
 * the one tag among `references` that identifies as that type. When several do,
 * it is none of them: {@link tagsFor} lists them for the error.
 */
export class ServiceIds {
  private readonly ids = new Map<unknown, string>();
  private readonly taken = new Set<string>();
  private readonly tags = new Map<ts.Type, Map<unknown, ServiceReference>>();
  private readonly several = new Map<string, readonly string[]>();
  /** The types met of an interface or a type alias, by its symbol. */
  private readonly typesOf = new Map<ts.Symbol, Set<ts.Type>>();

  /** @param references every service the resolution may meet */
  constructor(references: Iterable<ServiceReference>) {
    for (const reference of references) {
      const { type } = reference;
      for (const named of [type?.getSymbol(), type?.aliasSymbol]) {
        if (named) this.typesOf.set(named, (this.typesOf.get(named) ?? new Set()).add(type!));
      }
      if (!reference.isTag || !reference.type || !reference.symbol) continue;
      const tags = this.tags.get(reference.type) ?? new Map<unknown, ServiceReference>();
      tags.set(serviceKey(reference.symbol), reference);
      this.tags.set(reference.type, tags);
    }
  }

  id(reference: ServiceReference): string {
    const { symbol, isTag, text } = reference;
    if (!symbol) return this.allocate(`\0unresolved:${text}`, text);
    if (isTag) return this.allocate(serviceKey(symbol), symbol.name, symbol);
    // `requires: [Store]` for a generic `Store` is the one `Store<…>` there is.
    const types = [...(this.typesOf.get(symbol) ?? [])];
    const type = reference.type ?? (types.length === 1 ? types[0] : undefined);
    const tags = [...((type && this.tags.get(type)?.values()) ?? [])];
    if (tags.length === 1) return this.id(tags[0]);
    const id = this.allocate(type ?? serviceKey(symbol), symbol.name, symbol);
    if (tags.length > 1) {
      this.several.set(
        id,
        tags.map((t) => t.symbol?.name ?? t.text)
      );
    }
    return id;
  }

  /** The tags that `id`, a type and not a tag, could mean, when there are several. */
  tagsFor(id: string): readonly string[] | undefined {
    return this.several.get(id);
  }

  private allocate(key: unknown, name: string, service?: ts.Symbol): string {
    const existing = this.ids.get(key);
    if (existing) return existing;
    let id = name;
    if (this.taken.has(id) && service) {
      const file = service.declarations?.[0]?.getSourceFile().fileName ?? "?";
      id = `${name} (${file})`;
    }
    this.taken.add(id);
    this.ids.set(key, id);
    return id;
  }
}

// ---------------------------------------------------------------------------
// Layers
// ---------------------------------------------------------------------------

/** A layer const (`layer<…>(…)` or `@layer(…)`), derived from its declaration. */
export interface LayerDeclaration {
  readonly declaration: ts.VariableDeclaration;
  /** The const's own name (in its declaring file). */
  readonly name: string;
  /** The service it provides. */
  readonly service: ServiceReference;
  /** The required services, without a `Scope`, which the layer itself gives. */
  readonly requires: readonly ServiceReference[];
  readonly layerType: "succeed" | "effect" | "scoped";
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
 * Which `Layer` constructor fits an implementation of `service`:
 * - an object literal, a value that is not an Effect, or one that is the
 *   service itself (a `Ref` is an Effect too) → `Layer.succeed`
 * - an Effect that needs a `Scope`, or whose requirements are not known →
 *   `Layer.scoped`, which runs an Effect without resources as `Layer.effect` does
 * - any other Effect → `Layer.effect`
 *
 * The checker is asked about the initializer as the user wrote it. The
 * requirements are not known where they depend on a tag that `@service`
 * generates in this pass.
 */
export function detectLayerType(
  initializer: ts.Expression,
  checker: ts.TypeChecker | undefined,
  service: ts.Symbol | undefined
): "succeed" | "effect" | "scoped" {
  const expr = unwrapExpression(initializer);
  if (ts.isObjectLiteralExpression(expr)) return "succeed";
  if (!checker || isSyntheticNode(expr)) return "scoped";
  const type = checker.getTypeAtLocation(expr);
  if (isUnknownType(type)) return "scoped";
  const effects = unionMembers(type).flatMap((t) => effectVariance(checker, t) ?? []);
  if (effects.length === 0 || isServiceValue(checker, type, service)) return "succeed";
  return effects.some((variance) => mayNeedScope(checker, variance)) ? "scoped" : "effect";
}

/** Can `initializer` be either an Effect that makes `service` or a plain value (`cond ? { … } : Effect.gen(…)`)? */
export function isEffectOrValue(
  checker: ts.TypeChecker,
  initializer: ts.Expression,
  service: ts.Symbol | undefined
): boolean {
  const expr = unwrapExpression(initializer);
  if (isSyntheticNode(expr)) return false;
  const type = checker.getTypeAtLocation(expr);
  const members = unionMembers(type);
  const effects = members.filter((t) => effectVariance(checker, t)).length;
  return effects > 0 && effects < members.length && !isServiceValue(checker, type, service);
}

/**
 * Is a value of `type`, an Effect, the service itself? Only for a service that
 * is an Effect (a `Ref`, a `Deferred`, a `Queue`): an Effect also fits a
 * service typed `any` or `{}`, and is there what makes it.
 */
function isServiceValue(
  checker: ts.TypeChecker,
  type: ts.Type,
  service: ts.Symbol | undefined
): boolean {
  const shape = service && serviceShape(checker, service);
  return (
    shape !== undefined &&
    unionMembers(shape).some((t) => effectVariance(checker, t)) &&
    checker.isTypeAssignableTo(type, shape)
  );
}

function isUnknownType(type: ts.Type): boolean {
  return (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never)) !== 0;
}

function unionMembers(type: ts.Type): readonly ts.Type[] {
  return type.isUnion() ? type.types : [type];
}

/** The type of effect's `[EffectTypeId]` member, which every Effect has; undefined for other values. */
function effectVariance(checker: ts.TypeChecker, type: ts.Type): ts.Type | undefined {
  return effectSymbolMember(checker, type, "EffectTypeId");
}

/** Do the requirements of an Effect hold a `Scope`, or something that is not known here? */
function mayNeedScope(checker: ts.TypeChecker, variance: ts.Type): boolean {
  const r = variance.getProperty("_R");
  const required = r && checker.getTypeOfSymbol(r).getCallSignatures()[0]?.getReturnType();
  if (!required) return true;
  return unionMembers(required).some((t) => {
    // `any` where a service has no type yet, or a type parameter.
    if (t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Instantiable))
      return true;
    return isScope(t.getSymbol());
  });
}

/** Is `symbol` effect's `Scope`, the type or its tag? */
function isScope(symbol: ts.Symbol | undefined): boolean {
  return symbol?.name === "Scope" && isDeclaredByEffect(symbol);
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

/**
 * `@layer(Service, { requires: [A, B] })` → its argument expressions. `unreadable`
 * are the parts of the options that may name a service but not by a name or a dotted
 * name in the list, so they are left out.
 */
export function parseLayerDecoratorArgs(
  args: readonly ts.Expression[]
): { service: ts.Expression; requires: ts.Expression[]; unreadable: ts.Node[] } | undefined {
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
  const unreadable: ts.Node[] = [];
  const isNothing = (e: ts.Expression) =>
    e.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(e) && e.text === "undefined");
  const options = args[1] && unwrapExpression(args[1]);
  if (!options || isNothing(options)) return { service, requires, unreadable };
  if (!ts.isObjectLiteralExpression(options)) return { service, requires, unreadable: [options] };
  for (const prop of options.properties) {
    const isUnnamed = !prop.name || ts.isComputedPropertyName(prop.name);
    if (isUnnamed) unreadable.push(prop);
    if (!prop.name || !(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))) continue;
    if (prop.name.text !== "requires") continue;
    const list = ts.isPropertyAssignment(prop) ? unwrapExpression(prop.initializer) : undefined;
    if (!list || !ts.isArrayLiteralExpression(list)) {
      if (!list || !isNothing(list)) unreadable.push(prop);
      continue;
    }
    for (const el of list.elements.map(unwrapExpression)) {
      if (ts.isOmittedExpression(el)) continue;
      const isName =
        ts.isIdentifier(el) || ts.isStringLiteral(el) || ts.isPropertyAccessExpression(el);
      (isName ? requires : unreadable).push(el);
    }
  }
  return { service, requires, unreadable };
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

/** What the type arguments of `layer<Service, [Requires], Error>(…)` say. */
export interface LayerCallServices {
  /** The name in the first type argument (`UserRepo`, `typeof Clock`); undefined for another kind of type. */
  readonly service: ts.TypeReferenceNode | ts.TypeQueryNode | undefined;
  readonly requires: readonly ServiceReference[];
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
  const requires: ServiceReference[] = [];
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
  out: ServiceReference[],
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

/** A service, or a union (or intersection) of them, possibly behind an alias. */
function readServices(
  checker: ts.TypeChecker,
  node: ts.TypeNode,
  out: ServiceReference[],
  unreadable: ts.TypeNode[],
  seen: ReadonlySet<ts.Node>
): void {
  const type = skipTypeParentheses(node);
  if (ts.isUnionTypeNode(type) || ts.isIntersectionTypeNode(type)) {
    for (const member of type.types) readServices(checker, member, out, unreadable, seen);
    return;
  }
  const alias = typeAliasOf(checker, type);
  if (alias && !seen.has(alias) && namesServices(alias.type)) {
    return readServices(checker, alias.type, out, unreadable, new Set([...seen, alias]));
  }
  if (!ts.isTypeReferenceNode(type) && !ts.isTypeQueryNode(type)) {
    unreadable.push(node);
    return;
  }
  const symbol = resolveServiceName(checker, type);
  const service = serviceReference(
    checker,
    symbol,
    serviceNameText(type),
    ts.isTypeReferenceNode(type) && !isSyntheticNode(type)
      ? checker.getTypeFromTypeNode(type)
      : undefined
  );
  // `typeof` a value that is no tag. A type that is no service has its error
  // where a layer for it is missed.
  if (ts.isTypeQueryNode(type) && symbol && !service.isTag) unreadable.push(node);
  else out.push(service);
}

/** Is an alias of `node` a name for services, and not itself the type a tag identifies as? */
function namesServices(node: ts.TypeNode): boolean {
  const type = skipTypeParentheses(node);
  return (
    ts.isUnionTypeNode(type) ||
    ts.isIntersectionTypeNode(type) ||
    ts.isTypeReferenceNode(type) ||
    ts.isTypeQueryNode(type)
  );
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

/** The declaration that `UserRepo` or `typeof Clock` names. */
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

function deriveLayer(
  declaration: ts.VariableDeclaration,
  checker: ts.TypeChecker
): LayerDeclaration | undefined {
  if (!ts.isIdentifier(declaration.name) || !declaration.initializer) return undefined;
  const name = declaration.name.text;
  const decorator = layerDecoratorOf(declaration, checker);
  if (!decorator) {
    const call = layerCallOf(declaration.initializer, checker);
    if (!call) return undefined;
    const { service, requires } = parseLayerCall(checker, call);
    if (!service) return undefined;
    const [provided] = serviceReferencesOf(checker, service).services;
    if (!provided) return undefined;
    const [impl] = call.arguments;
    return {
      declaration,
      name,
      service: provided,
      requires: requires.filter((r) => !isScope(r.symbol)),
      layerType: impl ? detectLayerType(impl, checker, provided.symbol) : "effect",
    };
  }
  if (!ts.isCallExpression(decorator.expression)) return undefined;
  const parsed = parseLayerDecoratorArgs(decorator.expression.arguments);
  if (!parsed) return undefined;
  // One that has its own error where the decorator expands is left out here.
  if (tagPropertyError(checker, parsed.service)) return undefined;
  const requires = parsed.requires.filter((expr) => !tagPropertyError(checker, expr));
  const serviceOf = (expr: ts.Expression): ServiceReference =>
    serviceReference(checker, resolveServiceExpression(checker, expr), referenceText(expr));
  const service = serviceOf(parsed.service);
  return {
    declaration,
    name,
    service,
    requires: requires.map(serviceOf).filter((r) => !isScope(r.symbol)),
    layerType: detectLayerType(declaration.initializer, checker, service.symbol),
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
 * Every layer const (top level) in `program`'s own source files and those of
 * linked packages, in program file order. Built once per program, on first use.
 */
export function getProgramLayers(program: ts.Program): readonly LayerDeclaration[] {
  const cache = cacheFor(program);
  if (cache.all) return cache.all;
  const all: LayerDeclaration[] = [];
  for (const sourceFile of program.getSourceFiles()) {
    if (!isProjectSource(program, sourceFile)) continue;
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

function servicesOfType(checker: ts.TypeChecker, type: ts.Type): ServiceReference[] | undefined {
  if (type.flags & ts.TypeFlags.Never) return [];
  const out: ServiceReference[] = [];
  for (const member of unionMembers(type)) {
    const symbol = member.aliasSymbol ?? member.getSymbol();
    if (!symbol) return undefined;
    out.push(serviceReference(checker, symbol, symbol.name, member));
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
): { provides: ServiceReference[]; requires: ServiceReference[] } | undefined {
  // The interface, also behind an alias (`LayerFor`, or one of the user's).
  const symbol = type.getSymbol();
  if (!symbol || !isEffectLayerSymbol(symbol)) return undefined;
  const args = checker.getTypeArguments(type as ts.TypeReference);
  if (args.length < 1) return undefined;
  const provides = servicesOfType(checker, args[0]);
  const requires = args.length >= 3 ? servicesOfType(checker, args[2]) : [];
  if (!provides || !requires) return undefined;
  return { provides, requires };
}
