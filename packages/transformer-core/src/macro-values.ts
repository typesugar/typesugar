/**
 * A macro used as a value: `const now = comptime`, `parse(is<User>, data)`, `const { is } = T`.
 *
 * Only a call, a template's tag or a decorator expands. The value is the function that the package
 * exports for the types' sake, which throws or does nothing at run time: an error (TS9236) for a
 * macro that says so (`mustExpand`).
 *
 * So is a call or a tag of a form that isn't expanded: `P.T.comptime(…)`, `` T.regex`…` ``.
 *
 * Read from what the file became: what a macro takes out, as in `cfg("debug", is, undefined)`, does no
 * harm. Which macro a name means is found as for a call: by the file's import of it, resolved through
 * the checker to the export the macro is registered for.
 */

import * as ts from "typescript";
import {
  TS9236,
  declaringFiles,
  globalResolutionScope,
  isDeriveName,
  isInOptedOutScope,
  isMacroCallee,
  isMacroOptedOut,
  isProgramFile,
  isSyntheticNode,
  tagParts,
  type AttributeMacro,
  type MacroContext,
  type MacroDefinition,
} from "@typesugar/core";
import { resolveModuleSpecifier, resolveSymbolToMacro } from "./import-resolution.js";

type Context = Pick<MacroContext, "sourceFile" | "typeChecker" | "program" | "diagnostic">;

/** What an import binds (`is`), or a member of it (`T.is`). */
type Name = ts.Identifier | (ts.PropertyAccessExpression & { readonly expression: Name });

/** Or typesugar's `@derive`, which is no registered macro. */
type Macro = MacroDefinition | Pick<AttributeMacro, "kind" | "mustExpand" | "optOutFeature">;

const KINDS = ["expression", "tagged-template", "attribute"] as const;

const DERIVE: Macro = { kind: "attribute", mustExpand: true };

/** Report the macros that are values in `statements`, which the file `ctx.sourceFile` became. */
export function reportMacroValues(ctx: Context, statements: readonly ts.Statement[]): void {
  if (!isProgramFile(ctx)) return;
  const imports = new Imports(ctx);
  if (imports.isEmpty) return;
  /** What a macro made may have a node of the file twice. */
  const reported = new Set<ts.Node>();

  const report = (at: ts.Node, name: string, on?: Name): boolean => {
    const macros = imports.macrosOf(name, on);
    // `invariant` may be a function that works, and a decorator.
    if (macros.length === 0 || !macros.every((m) => m.mustExpand)) return false;
    if (!imports.isBinding(rootOf(on ?? (at as ts.Identifier)))) return false;
    const { sourceFile } = ctx;
    const isOptedOut =
      isInOptedOutScope(sourceFile, at, globalResolutionScope, "macros") ||
      macros.some((m) => isMacroOptedOut(sourceFile, at, m));
    if (isOptedOut || reported.has(at)) return true;
    reported.add(at);
    ctx
      .diagnostic(TS9236)
      .at(at)
      .withArgs({ name: on ? `${textOf(on)}.${name}` : name, where: WHERE[macros[0].kind]! })
      .help(helpFor(name, macros[0]))
      .emit();
    return true;
  };

  const visit = (node: ts.Node): void => {
    if (holdsNoValue(node)) return;
    if (ts.isExpressionWithTypeArguments(node)) return visit(node.expression); // `is<User>`
    if (isName(node)) {
      const isMacro = ts.isIdentifier(node)
        ? report(node, node.text)
        : report(node, node.name.text, node.expression);
      if (isMacro || ts.isIdentifier(node)) return;
      return visit(node.expression);
    }
    if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name)) {
      const { initializer } = node;
      if (initializer && isName(initializer)) {
        for (const { propertyName, name } of node.name.elements) {
          const member = propertyName ?? name;
          if (ts.isIdentifier(member)) report(member, member.text, initializer);
        }
      }
    }
    if (ts.isTaggedTemplateExpression(node) && imports.isMemberTag(node.tag)) {
      return visit(node.template); // `gql.billing`, with the macro `gql`
    }
    const used = macroIn(node);
    ts.forEachChild(node, (child) => {
      if (child !== used) visit(child);
      else if (ts.isPropertyAccessExpression(used)) visit(used.expression); // `is.call(…)`
    });
  };
  statements.forEach(visit);
}

/** The names that a file's imports bind, and the macros that they lead to. */
class Imports {
  private readonly names: ReadonlyMap<string, ts.Identifier>;
  /** By what is written: `is`, `T.is`. */
  private readonly macros = new Map<string, readonly Macro[]>();

  constructor(private readonly ctx: Context) {
    this.names = new Map(ctx.sourceFile.statements.flatMap(boundBy).map((id) => [id.text, id]));
  }

  get isEmpty(): boolean {
    return this.names.size === 0;
  }

  /** Is `id` one of the names, and not something else of that name? */
  isBinding(id: ts.Identifier): boolean {
    const { sourceFile, typeChecker } = this.ctx;
    const binding = this.names.get(id.text);
    if (!binding || isSyntheticNode(id) || id.getSourceFile() !== sourceFile) return false;
    const symbol = ts.isShorthandPropertyAssignment(id.parent)
      ? typeChecker.getShorthandAssignmentValueSymbol(id.parent)
      : typeChecker.getSymbolAtLocation(id);
    return symbol !== undefined && symbol === typeChecker.getSymbolAtLocation(binding);
  }

  /** The macros that the import `name` is, or the member `name` of the namespace `on`. */
  macrosOf(name: string, on?: Name): readonly Macro[] {
    const written = on ? `${textOf(on)}.${name}` : name;
    let macros = this.macros.get(written);
    if (!macros) this.macros.set(written, (macros = this.findMacros(name, on)));
    return macros;
  }

  /** Is `tag` a member of a tag whose macro takes its members? */
  isMemberTag(tag: ts.Expression): boolean {
    const parts = tagParts(tag);
    return (
      parts?.member !== undefined &&
      this.macrosOf(parts.base.text).some((m) => m.kind === "tagged-template" && m.memberTags)
    );
  }

  private findMacros(name: string, on: Name | undefined): readonly Macro[] {
    const { sourceFile, typeChecker } = this.ctx;
    const symbol = this.symbolOf(name, on);
    if (!symbol) return [];
    const macros = KINDS.flatMap(
      (kind) => resolveSymbolToMacro(typeChecker, sourceFile, symbol, name, kind, on) ?? []
    );
    return macros.length === 0 && isDerive(this.aliased(symbol)) ? [DERIVE] : macros;
  }

  private symbolOf(name: string, on: Name | undefined): ts.Symbol | undefined {
    const { typeChecker } = this.ctx;
    if (!on) {
      const binding = this.names.get(name);
      return binding && typeChecker.getSymbolAtLocation(binding);
    }
    const object = ts.isIdentifier(on)
      ? this.symbolOf(on.text, undefined)
      : this.symbolOf(on.name.text, on.expression);
    const module = object && this.aliased(object);
    return module && module.flags & ts.SymbolFlags.ValueModule
      ? typeChecker.tryGetMemberInModuleExports(name, module)
      : undefined;
  }

  private aliased(symbol: ts.Symbol): ts.Symbol {
    return symbol.flags & ts.SymbolFlags.Alias
      ? this.ctx.typeChecker.getAliasedSymbol(symbol)
      : symbol;
  }
}

/** The names that `statement`, if it is an import, binds to more than types. */
function boundBy(statement: ts.Statement): ts.Identifier[] {
  if (ts.isImportEqualsDeclaration(statement)) return statement.isTypeOnly ? [] : [statement.name];
  const clause = ts.isImportDeclaration(statement) ? statement.importClause : undefined;
  if (!clause || clause.isTypeOnly) return [];
  const { name, namedBindings } = clause;
  const named = !namedBindings
    ? []
    : ts.isNamespaceImport(namedBindings)
      ? [namedBindings.name]
      : namedBindings.elements.filter((e) => !e.isTypeOnly).map((e) => e.name);
  return name ? [name, ...named] : named;
}

function isDerive(symbol: ts.Symbol): boolean {
  if (!isDeriveName(symbol.name)) return false;
  const module = resolveModuleSpecifier(declaringFiles(symbol)[0]?.fileName ?? "");
  return module !== undefined && /^(typesugar|@typesugar\/.*)$/.test(module);
}

function isName(node: ts.Node): node is Name {
  return ts.isIdentifier(node) || (ts.isPropertyAccessExpression(node) && isName(node.expression));
}

const rootOf = (name: Name): ts.Identifier =>
  ts.isIdentifier(name) ? name : rootOf(name.expression);

const textOf = (name: Name): string =>
  ts.isIdentifier(name) ? name.text : `${textOf(name.expression)}.${name.name.text}`;

/** Types, and the lists of imports and exports, which pass a macro on as what it is. */
function holdsNoValue(node: ts.Node): boolean {
  return (
    (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isImportDeclaration(node) ||
    ts.isImportEqualsDeclaration(node) ||
    ts.isExportDeclaration(node) ||
    (ts.isHeritageClause(node) && node.token === ts.SyntaxKind.ImplementsKeyword)
  );
}

/** The name in `node` that is expanded there if it is a macro's, or that only passes the macro on. */
function macroIn(node: ts.Node): Name | undefined {
  if (ts.isCallExpression(node) || ts.isDecorator(node)) {
    return isMacroCallee(node.expression) ? node.expression : undefined;
  }
  if (ts.isTaggedTemplateExpression(node)) return ts.isIdentifier(node.tag) ? node.tag : undefined;
  // `export default is`, and `typeof is`, which only asks.
  const isHarmless = ts.isExportAssignment(node) || ts.isTypeOfExpression(node);
  return isHarmless && isName(node.expression) ? node.expression : undefined;
}

const WHERE: Partial<Record<MacroDefinition["kind"], string>> = {
  expression: "where it is called, by its own name or as a member of one namespace",
  "tagged-template": "as the tag of a template, by its own name",
  attribute: "as a decorator or a JSDoc tag",
};

function helpFor(name: string, { kind }: Macro): string {
  const here = kind === "expression" ? "Call it here, or pass on what a call gives. " : "";
  return (
    `${here}To give it another name, rename its import; to pass it on to other files, write ` +
    `\`export { ${name} }\`.`
  );
}
