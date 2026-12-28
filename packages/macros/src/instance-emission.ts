/**
 * The code for an instance that a lookup found (PEP-073, "What is emitted").
 *
 * A concrete one is a reference: `eqString`. One that a function makes is kept
 * in a variable that its first use fills, one for each distinct instance:
 * `(eqSet_Money ??= eqSet(Money.Eq))`. So the order of declarations doesn't
 * matter in a function, and files that import each other can load from each end.
 *
 * The variable is declared at the start of the file, or of the innermost block
 * that declares a type it is for.
 */

import * as ts from "typescript";
import type { MacroContext } from "@typesugar/core";
import {
  createCodePrinter,
  declaringFiles,
  getOrCreateWeak,
  importOf,
  isJavaScript,
  isTypeNodeNameableAt,
  typeToPortableTypeNode,
} from "@typesugar/core";
import type { InstanceType } from "./generic-instance.js";
import { isTakenApart, nameOf, otherTypesOf, type Found, type Part } from "./instance-lookup.js";
import {
  type AskingContext,
  buildInstanceReference,
  buildInstanceReferenceAt,
} from "./instance-resolver.js";
import {
  resolveTypeclassNameAt,
  sameTypeclassRef,
  typeclassCacheKey,
} from "./typeclass-identity.js";
import { isSameType } from "./same-type.js";

/** Starts a scope for names, and has statements that always run in order. */
type Container = ts.SourceFile | ts.Block | ts.ModuleBlock;

/** Where the code for an instance goes. */
export interface UseSite {
  /** The call that it replaces, or undefined for the code of a derive. */
  readonly at?: ts.Node;
  /** What the code is written in or next to: only the blocks around it can declare a variable for it. */
  readonly within: ts.Node | undefined;
}

/** The expression for `found`, to emit at `site`. */
export function buildFound(ctx: MacroContext, found: Found, site: UseSite): ts.Expression {
  const { resolved } = found.instance;
  if (!resolved.generic) return reference(ctx, found, site);
  const made = makerCall(ctx, found, site);
  const container = containerOf(ctx, found, site);
  const annotation =
    container && instanceTypeNode(ctx, found.sought, container, otherTypesOf(ctx, found));
  // In a `switch` clause without braces nothing always runs first, and a type that the file can't
  // name, or one without an end, can't be written: built at each use.
  if (!annotation) return made;
  const f = ctx.factory;
  const isModule = ts.isSourceFile(container);
  const declaredAs = f.createUnionTypeNode([
    annotation,
    f.createKeywordTypeNode(ts.SyntaxKind.UndefinedKeyword),
  ]);
  const variable = ctx.declareOnce(container, keyOf(ctx, found), labelOf(ctx, found), (name) =>
    withType(ctx, "type", declaredAs, (type) =>
      f.createVariableStatement(
        undefined,
        f.createVariableDeclarationList(
          [f.createVariableDeclaration(name, undefined, type)],
          // `var`: a function of the file can run before the file does, called by one that it
          // imports. Nothing can call into a block before it starts.
          isModule ? ts.NodeFlags.None : ts.NodeFlags.Let
        )
      )
    )
  );
  return f.createParenthesizedExpression(
    f.createBinaryExpression(variable, ts.SyntaxKind.QuestionQuestionEqualsToken, made)
  );
}

function reference(
  ctx: MacroContext,
  { instance }: Found,
  { at: call, within }: UseSite
): ts.Expression {
  // At the top of the file nothing hides a name of the file.
  const at = call ?? (within?.parent && !ts.isSourceFile(within.parent) ? within : undefined);
  return at
    ? buildInstanceReferenceAt(ctx, instance.resolved, at)
    : buildInstanceReference(ctx, instance.resolved);
}

/** `eqSet(Money.Eq)`. */
function makerCall(ctx: MacroContext, found: Found, site: UseSite): ts.Expression {
  const parts = found.needs.map((need) => {
    if (isTakenApart(need)) return apartCall(ctx, need, site);
    const { generic } = need.instance.resolved;
    return generic ? makerCall(ctx, need, site) : reference(ctx, need, site);
  });
  return ctx.factory.createCallExpression(reference(ctx, found, site), undefined, parts);
}

/** `eq_string_or_null()`: a function that makes what a derive does for a type that nothing fits. */
function apartCall(
  ctx: MacroContext,
  part: Extract<Part, { apart: unknown }>,
  site: UseSite
): ts.Expression {
  const f = ctx.factory;
  const { sought, apart } = part;
  const container = containerOf(ctx, part, site);
  const type = container && instanceTypeNode(ctx, sought, container);
  if (!type) return apart(false);
  const label = apartLabel(ctx, sought);
  const name = ctx.declareOnce(container, keyOf(ctx, part), label, (declared) =>
    withType(ctx, "returns", type, (written) =>
      f.createFunctionDeclaration(
        undefined,
        undefined,
        declared,
        undefined,
        [],
        written,
        f.createBlock([f.createReturnStatement(apart(true))], true)
      )
    )
  );
  return f.createCallExpression(name, undefined, []);
}

/** What `declare` gives, with its type: in JavaScript that is in a comment, with `tag`. */
function withType<T extends ts.Statement>(
  { sourceFile }: MacroContext,
  tag: "type" | "returns",
  type: ts.TypeNode,
  declare: (type?: ts.TypeNode) => T
): T {
  if (!isJavaScript(sourceFile)) return declare(type);
  const printed = typePrinter.printNode(ts.EmitHint.Unspecified, type, sourceFile);
  // Only a string in the type can have the end of the comment in it, and says the same this way.
  const text = printed.replaceAll("*/", "*\\/");
  const { MultiLineCommentTrivia } = ts.SyntaxKind;
  return ts.addSyntheticLeadingComment(
    declare(),
    MultiLineCommentTrivia,
    `* @${tag} {${text}} `,
    true
  );
}
const typePrinter = createCodePrinter({ removeComments: true });

// ============================================================================
// Names and keys
// ============================================================================

/** `eqSet_Money`, for `eqSet(Money.Eq)`. Only a label. */
function labelOf(ctx: MacroContext, part: Part): string {
  if (isTakenApart(part)) return apartLabel(ctx, part.sought);
  const [name] = nameOf(part.instance).split(".");
  return [name, ...part.needs.map((need) => labelOf(ctx, need))].join("_");
}

/** `eq_string_or_null`. */
function apartLabel({ typeChecker }: MacroContext, { typeclass, type }: InstanceType): string {
  const words = typeChecker
    .typeToString(type, undefined, ts.TypeFormatFlags.None)
    .replace(/\s*\|\s*/g, "_or_")
    .replace(/[^\p{ID_Continue}]+/gu, "_")
    .replace(/^_+|_+$/g, "");
  return `${typeclass.name[0].toLowerCase()}${typeclass.name.slice(1)}_${words.slice(0, 40)}`;
}

/** By the checker: a type keeps its checker alive, and a rebuild can use the same SourceFile again. */
const typesOf = new WeakMap<ts.TypeChecker, WeakMap<ts.SourceFile, ts.Type[]>>();

/** Of the types that are the same as `type`, the first that the file asked for: `Outcome` is `Either<…>`. */
function firstAsked({ sourceFile, typeChecker }: MacroContext, type: ts.Type): number {
  const byFile = getOrCreateWeak(typesOf, typeChecker, () => new WeakMap());
  const asked = getOrCreateWeak(byFile, sourceFile, () => []);
  const known = asked.indexOf(type);
  const at = known < 0 ? asked.findIndex((t) => isSameType(typeChecker, t, type)) : known;
  return at < 0 ? asked.push(type) - 1 : at;
}

/** What tells one instance from another: its declaration and those it is made of, and its type. */
function keyOf(ctx: MacroContext, part: Part): string {
  const { typeclass, type } = part.sought;
  const others = isTakenApart(part) ? [] : otherTypesOf(ctx, part);
  const types = [type, ...others].map((t) => (t ? firstAsked(ctx, t) : "?"));
  const made = isTakenApart(part)
    ? ""
    : [
        `${part.instance.resolved.sourceModule}\0${part.instance.resolved.exportName}`,
        ...part.needs.map((need) => keyOf(ctx, need)),
      ].join(", ");
  return `${typeclassCacheKey(typeclass)}<${types.join()}>(${made})`;
}

// ============================================================================
// Where it is declared, and as what
// ============================================================================

/**
 * Of the blocks around `within`, the innermost that declares a type that `part`
 * or one of its needs is for. The file if none does, undefined for a `switch`
 * clause. A type of another block can be used here too
 * (`ReturnType<typeof make>`), and a variable of that block can't.
 */
function containerOf(ctx: MacroContext, part: Part, { within }: UseSite): Container | undefined {
  // Code that is only type-checked, as `cfg()` leaves out, is expanded after the blocks around it.
  if (ctx.isOnlyChecked) return undefined;
  const { sourceFile } = ctx;
  const around = new Set<ts.Node>();
  // A call that a macro wrote has no parent: the one that it was made from has.
  for (let n = within && ts.getOriginalNode(within); n && !ts.isSourceFile(n); n = n.parent) {
    around.add(n);
  }
  let innermost: ts.Node = sourceFile;
  let depth = 0;
  for (const declaration of around.size > 0 ? declarationsIn(ctx, part) : []) {
    if (declaration.getSourceFile() !== sourceFile) continue;
    const blocks: ts.Node[] = [];
    for (let n = declaration.parent; n && !ts.isSourceFile(n); n = n.parent) {
      if (ts.isBlock(n) || ts.isModuleBlock(n) || ts.isCaseOrDefaultClause(n)) blocks.push(n);
      // A type parameter belongs to the function, whose body starts further in.
      else if (n === declaration.parent && ts.isTypeParameterDeclaration(declaration)) {
        blocks.push(("body" in n && (n.body as ts.Node)) || n);
      }
    }
    const shared = blocks.filter((block) => around.has(block));
    if (shared.length > depth) [innermost, depth] = [shared[0], shared.length];
  }
  return ts.isSourceFile(innermost) || ts.isBlock(innermost) || ts.isModuleBlock(innermost)
    ? innermost
    : undefined;
}

/**
 * The declarations of the types that `part` and its needs are for, and of what
 * those are made of, behind an alias too. For a type that is taken apart, whose
 * code uses the instances of its fields, also those of its fields.
 */
function declarationsIn(ctx: MacroContext, part: Part): Set<ts.Declaration> {
  const { typeChecker: checker } = ctx;
  const seen = new Set<ts.Type>();
  const out = new Set<ts.Declaration>();
  const add = (symbol: ts.Symbol | undefined): void =>
    symbol?.declarations?.forEach((d) => out.add(d));
  const visit = (t: ts.Type, depth: number): void => {
    if (seen.has(t) || depth > 20) return;
    seen.add(t);
    const next = (inner: ts.Type): void => visit(inner, depth + 1);
    add(t.aliasSymbol);
    add(t.symbol);
    t.aliasTypeArguments?.forEach(next);
    if (t.isUnionOrIntersection()) t.types.forEach(next);
    (t as ts.TypeReference).typeArguments?.forEach(next);
    // A type of a declaration file can't be made of this file's.
    const files = t.symbol ? declaringFiles(t.symbol) : [];
    const isProjects = files.length === 0 || files.some((f) => !f.isDeclarationFile);
    if (!isTakenApart(part) || !(t.flags & ts.TypeFlags.Object) || !isProjects) return;
    for (const field of t.getProperties()) next(checker.getTypeOfSymbol(field));
    for (const { type } of checker.getIndexInfosOfType(t)) next(type);
  };
  visit(part.sought.type, 0);
  if (!isTakenApart(part)) {
    for (const need of part.needs) declarationsIn(ctx, need).forEach((d) => out.add(d));
  }
  return out;
}

/**
 * `type` as `at` can write it, by the names of its aliases where it can use them. Undefined if it
 * can't: an alias that holds itself has no other form.
 */
export function writtenType(
  ctx: AskingContext,
  type: ts.Type,
  at: ts.Node
): ts.TypeNode | undefined {
  const { program, typeChecker: checker, sourceFile } = ctx;
  // The checker only uses an alias by itself where it is exported.
  const { UseAliasDefinedOutsideCurrentScope } = ts.NodeBuilderFlags;
  const write = (flags?: ts.NodeBuilderFlags) => {
    const node = typeToPortableTypeNode(program, checker, sourceFile, type, at, flags);
    // The checker writes a type of another block by its name too.
    const isWhole = node && !isCutShort(node) && isTypeNodeNameableAt(checker, node, at);
    return isWhole ? node : undefined;
  };
  return write(UseAliasDefinedOutsideCurrentScope) ?? write();
}

/** A type that generated code has to name. */
export interface TypeForCode {
  readonly type: ts.Type;
  /** It as the code can write it, `any` if it can't: a new node each time. */
  readonly typeNode: () => ts.TypeNode;
}

/** `type` for code that is written in or next to `within`. */
export function typeForCode(
  ctx: MacroContext,
  type: ts.Type,
  within: ts.Node = ctx.sourceFile
): TypeForCode {
  const typeNode = (): ts.TypeNode =>
    writtenType(ctx, type, within) ?? ctx.factory.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword);
  return { type, typeNode };
}

/** Has the checker written `any` for a part that would go on without end? */
function isCutShort(node: ts.Node): boolean {
  const isElided = ts.getSyntheticLeadingComments(node)?.some((c) => c.text.includes("elided"));
  return !!isElided || !!ts.forEachChild(node, (child) => isCutShort(child) || undefined);
}

/** `Eq<Set<Money>>` as `container` can write it, or undefined if it can't. */
function instanceTypeNode(
  ctx: MacroContext,
  { typeclass, type }: InstanceType,
  container: Container,
  others: readonly (ts.Type | undefined)[] = []
): ts.TypeNode | undefined {
  const { typeChecker: checker, program, sourceFile, factory: f } = ctx;
  try {
    const all = [type, ...others].map((t) => t && writtenType(ctx, t, container));
    if (all.includes(undefined)) return undefined;
    const written = all as ts.TypeNode[];
    const here = resolveTypeclassNameAt(checker, typeclass.name, container, program);
    if (here && sameTypeclassRef(here, typeclass)) {
      return f.createTypeReferenceNode(typeclass.name, written);
    }
    const from = typeclass.symbol && importOf(program, checker, sourceFile, typeclass.symbol);
    return (
      from &&
      f.createImportTypeNode(
        f.createLiteralTypeNode(f.createStringLiteral(from.module)),
        undefined,
        f.createIdentifier(from.name),
        written
      )
    );
  } catch (e) {
    ctx.reportWarning(
      sourceFile,
      `typesugar couldn't write the type ${typeclass.name}<${checker.typeToString(type)}> ` +
        `(${e instanceof Error ? e.message : String(e)}); its instance is built at each use.`
    );
    return undefined;
  }
}
