/**
 * Keep the types of inlined calls in declarations emitted from the expanded
 * program.
 *
 * Declarations come from the EXPANDED program (declarations.ts). A
 * declaration whose initializer (or a function's body) contains a call the
 * pass inlined or specialized (transformer-core's `isInlinedCallSite`, live
 * state the inliner wrote for this file) can be typed more precisely there
 * than the call (`mapArr.map([1, 2], f)`, `unknown` as written, is
 * `number[]` once inlined), and the declaration then said a type the source
 * never declares (review 8). So before the expanded text is printed for the
 * declaration emit, each such exported declaration with an INFERRED type gets
 * the source's type as an explicit annotation, unless that is `any` (then
 * the expansion's inference is kept, as for a fluent `match()`). The
 * annotation is AST, from the checker's node builder (`typeToTypeNode`), on
 * the copy that is printed for the declarations; the JavaScript is untouched.
 *
 * `@opaque` types need no annotation: the declarations are made from a text
 * where `Some(3)` is still a call (core's erased-expression.ts), so the
 * expanded program infers its type.
 *
 * An object literal with a function that has an `= implicit()` parameter gets one too:
 * TypeScript writes an inferred type without the tag of that parameter (implicit-tags.ts).
 *
 * An annotation is only added when every name it uses can be written at the
 * declaration (`nameableAt`): a local class (`function loc() { class L {...}
 * return new L() }`) or a class expression's own `typeof Cls` would make the
 * declaration invalid where the expansion's inference was fine (review 9), so
 * such a declaration keeps that inference.
 */

import * as ts from "typescript";
import { isSyntheticNode, isTypeNodeNameableAt, typeToPortableTypeNode } from "@typesugar/core";
import { hasInlinedCallSites, isInlinedCallSite } from "@typesugar/transformer-core";
import { tagInferredType } from "./implicit-tags.js";
import { ProjectCheckerError } from "./project-checker/failure.js";

/**
 * `expanded` (the macro transformer's output for `original`, a file of
 * `program`) with the source's types annotated on its exported declarations
 * that contain an inlined call. Returns `expanded` itself when there is
 * nothing to annotate.
 */
export function annotateInlinedCallTypes(
  program: ts.Program,
  original: ts.SourceFile,
  expanded: ts.SourceFile
): ts.SourceFile {
  const mayHaveImplicit = original.text.includes("implicit");
  if (original.isDeclarationFile || (!hasInlinedCallSites(original) && !mayHaveImplicit)) {
    return expanded;
  }
  // JavaScript has no annotations, and TypeScript reports one (TS8010).
  if (/\.[cm]?jsx?$/.test(original.fileName)) return expanded;
  const checker = program.getTypeChecker();
  const exported = exportedDeclarations(checker, original);
  if (exported.size === 0) return expanded;
  const annotator = new Annotator(program, checker, original);
  const factory = ts.factory;

  /** The parse-tree node `node` was made from, if it is one of this file's exported declarations. */
  const sourceOf = <T extends ts.Node>(node: T): T | undefined => {
    const parsed = ts.getParseTreeNode(node) as T | undefined;
    return parsed && !isSyntheticNode(parsed) && parsed.getSourceFile() === original
      ? parsed
      : undefined;
  };

  let changed = false;
  const statements = expanded.statements.map((stmt): ts.Statement => {
    if (ts.isVariableStatement(stmt)) {
      let declChanged = false;
      const declarations = stmt.declarationList.declarations.map((decl) => {
        const source = sourceOf(decl);
        if (decl.type || !source || !exported.has(source) || !ts.isIdentifier(source.name)) {
          return decl;
        }
        const type = annotator.valueTypeFor(source, source.initializer);
        if (!type) return decl;
        declChanged = true;
        return factory.updateVariableDeclaration(
          decl,
          decl.name,
          decl.exclamationToken,
          type,
          decl.initializer
        );
      });
      if (!declChanged) return stmt;
      changed = true;
      return factory.updateVariableStatement(
        stmt,
        stmt.modifiers,
        factory.updateVariableDeclarationList(stmt.declarationList, declarations)
      );
    }
    if (ts.isFunctionDeclaration(stmt)) {
      const source = sourceOf(stmt);
      if (stmt.type || !stmt.body || !source || !exported.has(source)) return stmt;
      const type = annotator.returnTypeFor(source, containsInlinedCall(source.body));
      if (!type) return stmt;
      changed = true;
      return factory.updateFunctionDeclaration(
        stmt,
        stmt.modifiers,
        stmt.asteriskToken,
        stmt.name,
        stmt.typeParameters,
        stmt.parameters,
        type,
        stmt.body
      );
    }
    if (ts.isClassDeclaration(stmt)) {
      const source = sourceOf(stmt);
      if (!source || !exported.has(source)) return stmt;
      let membersChanged = false;
      const members = stmt.members.map((member) => {
        const updated = annotateMember(member, sourceOf(member), annotator, checker);
        if (updated !== member) membersChanged = true;
        return updated;
      });
      if (!membersChanged) return stmt;
      changed = true;
      return factory.updateClassDeclaration(
        stmt,
        stmt.modifiers,
        stmt.name,
        stmt.typeParameters,
        stmt.heritageClauses,
        members
      );
    }
    if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
      const source = sourceOf(stmt);
      if (!source) return stmt;
      const type = annotator.valueTypeFor(source, source.expression);
      if (!type) return stmt;
      changed = true;
      // `export default <expr>` declares `_default` with the expression's type.
      return factory.updateExportAssignment(
        stmt,
        stmt.modifiers,
        factory.createAsExpression(factory.createParenthesizedExpression(stmt.expression), type)
      );
    }
    return stmt;
  });
  return changed ? factory.updateSourceFile(expanded, statements) : expanded;
}

/** A public class member with an inferred type, annotated. */
function annotateMember(
  member: ts.ClassElement,
  source: ts.ClassElement | undefined,
  annotator: Annotator,
  checker: ts.TypeChecker
): ts.ClassElement {
  if (!source) return member;
  const modifiers = ts.getCombinedModifierFlags(source as ts.Declaration);
  if (
    modifiers & ts.ModifierFlags.Private ||
    (source.name && ts.isPrivateIdentifier(source.name))
  ) {
    return member;
  }
  const factory = ts.factory;
  if (ts.isMethodDeclaration(member) && ts.isMethodDeclaration(source) && !member.type) {
    const type = member.body
      ? annotator.returnTypeFor(source, containsInlinedCall(source.body))
      : undefined;
    if (!type) return member;
    return factory.updateMethodDeclaration(
      member,
      member.modifiers,
      member.asteriskToken,
      member.name,
      member.questionToken,
      member.typeParameters,
      member.parameters,
      type,
      member.body
    );
  }
  if (ts.isGetAccessorDeclaration(member) && ts.isGetAccessorDeclaration(source) && !member.type) {
    const type = annotator.returnTypeFor(source, containsInlinedCall(source.body));
    if (!type) return member;
    return factory.updateGetAccessorDeclaration(
      member,
      member.modifiers,
      member.name,
      member.parameters,
      type,
      member.body
    );
  }
  if (ts.isPropertyDeclaration(member) && ts.isPropertyDeclaration(source) && !member.type) {
    const type = annotator.typeFor(
      () => checker.getTypeAtLocation(source.name),
      source,
      containsInlinedCall(source.initializer)
    );
    if (!type) return member;
    return factory.updatePropertyDeclaration(
      member,
      member.modifiers,
      member.name,
      member.questionToken ?? member.exclamationToken,
      type,
      member.initializer
    );
  }
  return member;
}

/**
 * The declarations `file` exports (directly, or by a local `export { x }`):
 * the declaration emit only writes those, so only those are annotated.
 */
function exportedDeclarations(checker: ts.TypeChecker, file: ts.SourceFile): Set<ts.Node> {
  const out = new Set<ts.Node>();
  try {
    const moduleSymbol = checker.getSymbolAtLocation(file);
    if (!moduleSymbol) return out;
    for (const exported of checker.getExportsOfModule(moduleSymbol)) {
      const symbol =
        exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
      for (const decl of symbol.declarations ?? []) {
        if (decl.getSourceFile() === file) out.add(decl);
      }
    }
  } catch (e) {
    // Degrade to the expanded program's own inference, visibly (as typeFor does).
    console.warn(
      `[typesugar] declarations: could not read the exports of ${file.fileName}, so its ` +
        `declarations keep their expanded types: ${e instanceof Error ? e.message : String(e)}`
    );
    return new Set();
  }
  // `export default <expr>`
  for (const stmt of file.statements) {
    if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) out.add(stmt);
  }
  return out;
}

/** Does the source subtree `node` contain a call this pass inlined or specialized? */
function containsInlinedCall(node: ts.Node | undefined): boolean {
  if (!node) return false;
  if (isInlinedCallSite(node)) return true;
  return ts.forEachChild(node, (child) => containsInlinedCall(child) || undefined) ?? false;
}

class Annotator {
  constructor(
    private readonly program: ts.Program,
    private readonly checker: ts.TypeChecker,
    private readonly file: ts.SourceFile
  ) {}

  /**
   * The return type of a function-like `source`, as a type node, when its
   * body has an inlined call (`inlined`).
   */
  returnTypeFor(source: ts.SignatureDeclaration, inlined: boolean): ts.TypeNode | undefined {
    return this.typeFor(
      () => {
        const signature = this.checker.getSignatureFromDeclaration(source);
        return signature ? this.checker.getReturnTypeOfSignature(signature) : undefined;
      },
      source,
      inlined
    );
  }

  /**
   * The type of a variable or an `export default`, whose value is `value`: with an inlined
   * call in it, or with functions whose implicit parameters need a tag (implicit-tags.ts).
   */
  valueTypeFor(
    source: ts.VariableDeclaration | ts.ExportAssignment,
    value: ts.Expression | undefined
  ): ts.TypeNode | undefined {
    const from = ts.isVariableDeclaration(source) ? source.name : source.expression;
    const type = (isNeeded: boolean) =>
      this.typeFor(() => this.checker.getTypeAtLocation(from), source, isNeeded);
    return (
      tagInferredType(this.checker, value, () => type(true)) ?? type(containsInlinedCall(value))
    );
  }

  /**
   * `getType()` as a type node valid in `enclosing`'s file, when `inlined`
   * (the declaration contains an inlined call) and it isn't `any`; undefined
   * otherwise, or when it can't be written there.
   */
  typeFor(
    getType: () => ts.Type | undefined,
    enclosing: ts.Node,
    inlined = false
  ): ts.TypeNode | undefined {
    if (!inlined) return undefined;
    try {
      const type = getType();
      if (!type || type.flags & ts.TypeFlags.Any) return undefined;
      // Written as this file can name it (core's portable-type-node.ts).
      const node = typeToPortableTypeNode(this.program, this.checker, this.file, type, enclosing);
      return node && nameableAt(this.checker, node, enclosing) ? node : undefined;
    } catch (e) {
      if (e instanceof ProjectCheckerError) throw e; // The command fails with it.
      // Degrade to the expanded program's own inference, visibly.
      console.warn(
        `[typesugar] declarations: kept the expanded type of a declaration in ${this.file.fileName}: ${
          e instanceof Error ? e.message : String(e)
        }`
      );
      return undefined;
    }
  }
}

/**
 * Can `node` be written as the annotation of `declaration`? Core's
 * `isTypeNodeNameableAt`, resolved in the scope the annotation is in:
 * outside a function's body (its own type parameters are in scope, its
 * locals aren't), the class for a member (the class's type parameters), the
 * file for a variable. The declaration's own symbol is never accepted
 * (`const Cls: typeof Cls` is circular).
 */
function nameableAt(checker: ts.TypeChecker, node: ts.TypeNode, declaration: ts.Node): boolean {
  const ownTypeParameters = new Map<string, ts.Symbol>();
  const typeParameterHost = ts.isFunctionLike(declaration) ? declaration : undefined;
  for (const tp of typeParameterHost?.typeParameters ?? []) {
    const symbol = checker.getSymbolAtLocation(tp.name);
    if (symbol) ownTypeParameters.set(tp.name.text, symbol);
  }
  // Where the annotation's names resolve: the scope around the declaration
  // (a function's body locals are not in scope in its return type).
  const scope =
    ts.isClassElement(declaration) && ts.isClassLike(declaration.parent)
      ? declaration.parent
      : ts.isVariableDeclaration(declaration)
        ? declaration.parent.parent.parent
        : declaration.parent;
  const self =
    (ts.isVariableDeclaration(declaration) || ts.isClassElement(declaration)) &&
    declaration.name &&
    !ts.isComputedPropertyName(declaration.name)
      ? checker.getSymbolAtLocation(declaration.name)
      : undefined;
  return isTypeNodeNameableAt(checker, node, scope, { ownTypeParameters, self });
}
