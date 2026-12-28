/**
 * A macro used as a value: `const now = comptime`, `parse(is<User>, data)`, `const { is } = T`.
 *
 * Only a call, a template's tag or a decorator expands. The value is the function that the package
 * exports for the types' sake, which throws or does nothing at run time: an error (TS9236) for a
 * macro that says so (`mustExpand`). A call or a tag in a form that isn't expanded is the same
 * error: `P.T.comptime(…)`, `` T.regex`…` ``.
 *
 * Read from what the file became: what a macro takes out, as in `cfg("debug", is, undefined)`, does no
 * harm. Which macro a name means is found as for a call: by the symbol that the checker gives it,
 * resolved to the export that the macro is registered for.
 */

import * as ts from "typescript";
import {
  TS9236,
  aliased,
  declaringFiles,
  globalResolutionScope,
  isDeriveName,
  isInOptedOutScope,
  isMacroCallee,
  isMacroOptedOut,
  isProgramFile,
  isSyntheticNode,
  isTypesugarModule,
  sourceTextOf,
  tagParts,
  type AttributeMacro,
  type MacroContext,
  type MacroDefinition,
} from "@typesugar/core";
import { importClauseBindings } from "@typesugar/macros";
import {
  isMacroNameRegistered,
  resolveModuleSpecifier,
  resolveSymbolToMacro,
} from "./import-resolution.js";

type Context = Pick<MacroContext, "sourceFile" | "typeChecker" | "program" | "diagnostic">;

/** The macro of `kind` that `node`, a name or a member, means there by the name `name`. */
type ResolveMacro = (
  node: ts.Node,
  name: string,
  kind: MacroDefinition["kind"]
) => MacroDefinition | undefined;

/** Or typesugar's `@derive`, which is no registered macro. */
type Macro =
  | MacroDefinition
  | Pick<AttributeMacro, "kind" | "form" | "mustExpand" | "optOutFeature">;

const DERIVE: Macro = { kind: "attribute", mustExpand: true };

/** The kinds whose macros a file names in its code, and not only in a type or a tag. */
const KINDS = ["expression", "tagged-template", "attribute"] as const;

/** Report the macros that are values in `statements`, which the file `ctx.sourceFile` became. */
export function reportMacroValues(
  ctx: Context,
  resolve: ResolveMacro,
  statements: readonly ts.Statement[]
): void {
  const { sourceFile, typeChecker: checker } = ctx;
  if (!isProgramFile(ctx)) return;
  const imported = new Set(sourceFile.statements.flatMap(boundBy).map((id) => id.text));
  if (imported.size === 0) return;

  /** Can `name`, or the member `name` of `on`, be a macro? Asked before the checker is. */
  const mayBeMacro = (name: string, on?: ts.Expression): boolean =>
    imported.has(on ? rootOf(on) : name) ||
    // A constant can hold a namespace: `const N = T; use(N.comptime)`.
    (on !== undefined &&
      (isDeriveName(name) || KINDS.some((kind) => isMacroNameRegistered(name, kind))));

  const orDerive = (macros: Macro[], symbol: ts.Symbol): Macro[] =>
    macros.length === 0 && isDerive(aliased(checker, symbol)) ? [DERIVE] : macros;

  /** The macros that `symbol` is, for a name whose own node doesn't lead to them. */
  const macrosOf = (symbol: ts.Symbol | undefined, name: string, on?: ts.Expression): Macro[] => {
    if (!symbol) return [];
    const macros = KINDS.flatMap(
      (kind) => resolveSymbolToMacro(checker, sourceFile, symbol, name, kind, on) ?? []
    );
    return orDerive(macros, symbol);
  };

  const macrosAt = (node: ts.Identifier | ts.PropertyAccessExpression): Macro[] => {
    const [name, on] = ts.isIdentifier(node) ? [node.text] : [node.name.text, node.expression];
    if (!isOwnNode(sourceFile, node) || !mayBeMacro(name, on)) return [];
    const { parent } = node;
    const isShorthand = ts.isShorthandPropertyAssignment(parent) && parent.name === node;
    const symbol = isShorthand
      ? checker.getShorthandAssignmentValueSymbol(parent)
      : checker.getSymbolAtLocation(node);
    // A name that is no import's is the file's own, or a label or a key.
    if (!symbol || (!on && !(symbol.flags & ts.SymbolFlags.Alias))) return [];
    if (isShorthand) return macrosOf(symbol, name);
    return orDerive(
      KINDS.flatMap((kind) => resolve(node, name, kind) ?? []),
      symbol
    );
  };

  /** What a macro made may have a node of the file twice. */
  const reported = new Set<ts.Node>();

  /** Report that `at` is one of `macros`, and say whether it is. */
  const report = (at: ts.Node, macros: readonly Macro[], name: string, written: string) => {
    // `invariant` may be a function that works, and a decorator.
    if (macros.length === 0 || !macros.every((m) => m.mustExpand)) return false;
    const isOptedOut =
      isInOptedOutScope(sourceFile, at, globalResolutionScope, "macros") ||
      macros.some((m) => isMacroOptedOut(sourceFile, at, m));
    if (!isOptedOut && !reported.has(at)) {
      reported.add(at);
      ctx
        .diagnostic(TS9236)
        .at(at)
        .withArgs({ name: written, where: whereItWorks(macros[0]) })
        .help(helpFor(at, name, macros[0]))
        .emit();
    }
    return true;
  };

  /** Is `tag` a member of a tag whose macro takes its members, as `gql.billing`? */
  const isMemberTag = (tag: ts.Expression): boolean => {
    const { base, member } = tagParts(tag) ?? {};
    return (
      base !== undefined &&
      member !== undefined &&
      macrosAt(base).some((m) => m.kind === "tagged-template" && "memberTags" in m && m.memberTags)
    );
  };

  // An explicit stack: a chain such as a long sum nests thousands of levels deep.
  const stack: ts.Node[] = [];
  const pushAll = (nodes: readonly ts.Node[]): void => {
    for (let i = nodes.length - 1; i >= 0; i--) stack.push(nodes[i]);
  };
  pushAll(statements);
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (holdsNoValue(node)) continue;
    if (ts.isIdentifier(node)) {
      report(node, macrosAt(node), node.text, node.text);
      continue;
    }
    if (ts.isPropertyAccessExpression(node)) {
      const macros = macrosAt(node);
      const written = macros.length > 0 ? sourceTextOf(node) : "";
      if (!report(node, macros, node.name.text, written)) stack.push(node.expression);
      continue;
    }
    if (ts.isVariableDeclaration(node) && node.initializer && isOwnNode(sourceFile, node)) {
      const { initializer } = node;
      for (const member of membersTakenBy(node.name)) {
        if (!mayBeMacro(member.text, initializer)) continue;
        const symbol = checker.getTypeAtLocation(initializer).getProperty(member.text);
        const macros = macrosOf(symbol, member.text, initializer);
        report(member, macros, member.text, `${sourceTextOf(initializer)}.${member.text}`);
      }
    }
    if (ts.isTaggedTemplateExpression(node) && isMemberTag(node.tag)) {
      stack.push(node.template);
      continue;
    }
    const used = macroIn(sourceFile, node);
    const children: ts.Node[] = [];
    ts.forEachChild(node, (child) => {
      if (child !== used) children.push(child);
      else if (ts.isPropertyAccessExpression(used)) children.push(used.expression); // `is.call(…)`
    });
    pushAll(children);
  }
}

/** The names that `statement` binds, if it is an import. */
function boundBy(statement: ts.Statement): ts.Identifier[] {
  if (ts.isImportEqualsDeclaration(statement)) return [statement.name];
  const clause = ts.isImportDeclaration(statement) ? statement.importClause : undefined;
  return clause ? importClauseBindings(clause) : [];
}

/** The members that the pattern `name` takes from a value: `is` for `{ is: isA }`. */
function membersTakenBy(name: ts.BindingName): ts.Identifier[] {
  if (!ts.isObjectBindingPattern(name)) return [];
  return name.elements
    .filter((e) => !e.dotDotDotToken)
    .map((e) => e.propertyName ?? e.name)
    .filter(ts.isIdentifier);
}

/** Is `symbol` a function that a package of typesugar exports as `derive`, and no member of that name? */
function isDerive(symbol: ts.Symbol): boolean {
  const isExportable = (symbol.flags & (ts.SymbolFlags.Function | ts.SymbolFlags.Variable)) !== 0;
  if (!isExportable || !isDeriveName(symbol.name)) return false;
  const module = resolveModuleSpecifier(declaringFiles(symbol)[0]?.fileName ?? "");
  return module !== undefined && isTypesugarModule(module);
}

/** Can the checker be asked about `node`? Not where a macro made it. */
const isOwnNode = (sourceFile: ts.SourceFile, node: ts.Node): boolean =>
  !isSyntheticNode(node) && node.getSourceFile() === sourceFile;

/** The first name in `T.a.b`. */
function rootOf(on: ts.Expression): string {
  while (ts.isPropertyAccessExpression(on)) on = on.expression;
  return ts.isIdentifier(on) ? on.text : "";
}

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

/** What is expanded in `node` if it is a macro's name, or is only passed on there as the macro. */
function macroIn(
  sourceFile: ts.SourceFile,
  node: ts.Node
): ts.Identifier | ts.PropertyAccessExpression | undefined {
  // `pipe(x, is)` became `is(x)`, which nothing expands: `is` is written as an argument.
  const isWritten = (at: ts.Node) => !isOwnNode(sourceFile, at) || isCalleeOrTag(at);
  if (ts.isCallExpression(node) || ts.isDecorator(node)) {
    const { expression: callee } = node;
    return isMacroCallee(callee) && isWritten(callee) ? callee : undefined;
  }
  if (ts.isTaggedTemplateExpression(node)) {
    return ts.isIdentifier(node.tag) && isWritten(node.tag) ? node.tag : undefined;
  }
  // `export default is`; `typeof is`, which only asks; and `void is`, which keeps the import used.
  const isHarmless =
    ts.isExportAssignment(node) || ts.isTypeOfExpression(node) || ts.isVoidExpression(node);
  if (!isHarmless) return undefined;
  const { expression } = node;
  const isName = ts.isIdentifier(expression) || ts.isPropertyAccessExpression(expression);
  return isName ? expression : undefined;
}

/** Is `at` what a call or a decorator names in the source, or a template's tag? */
function isCalleeOrTag(at: ts.Node): boolean {
  const { parent } = at;
  return ts.isTaggedTemplateExpression(parent)
    ? parent.tag === at
    : (ts.isCallExpression(parent) || ts.isDecorator(parent)) && parent.expression === at;
}

/** Where `macro` is expanded, as the end of "it only works …". */
function whereItWorks(macro: Macro): string {
  if (macro.kind === "expression") {
    return "where it is called, by its own name or as a member of one namespace";
  }
  if (macro.kind === "tagged-template") return "as the tag of a template, by its own name";
  const form = "form" in macro ? macro.form : undefined;
  if (form === "tag") return "as a JSDoc tag";
  return form === "decorator" ? "as a decorator" : "as a decorator or a JSDoc tag";
}

function helpFor(at: ts.Node, name: string, { kind }: Macro): string {
  if (isCalleeOrTag(at)) return `Import \`${name}\` by name, and write that name here.`;
  const here = kind === "expression" ? "Call it here, or pass on what a call gives. " : "";
  return (
    `${here}To give it another name, rename its import; to pass it on to other files, write ` +
    `\`export { ${name} }\`.`
  );
}
