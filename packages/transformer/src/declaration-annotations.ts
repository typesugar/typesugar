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
 * A type with a function in it that has an `= implicit()` parameter isn't written either: the
 * source's doesn't have the `Implicit<…>` that says so (implicit-types.ts). The functions
 * in the value get their return types instead.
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
import { writesImplicit } from "./implicit-types.js";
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
  if (original.isDeclarationFile || !hasInlinedCallSites(original)) return expanded;
  // JavaScript has no annotations, and TypeScript reports one (TS8010).
  if (/\.[cm]?jsx?$/.test(original.fileName)) return expanded;
  const checker = program.getTypeChecker();
  const exported = exportedDeclarations(checker, original);
  if (exported.size === 0) return expanded;
  const annotator = new Annotator(program, checker, original);
  const factory = ts.factory;

  let changed = false;
  const statements = expanded.statements.map((stmt): ts.Statement => {
    if (ts.isVariableStatement(stmt)) {
      let declChanged = false;
      const declarations = stmt.declarationList.declarations.map((decl) => {
        const source = annotator.sourceOf(decl);
        if (decl.type || !source || !exported.has(source) || !ts.isIdentifier(source.name)) {
          return decl;
        }
        const typeOf = () => checker.getTypeAtLocation(source.name);
        const { type, value } = annotator.annotated(source, typeOf, decl.initializer);
        if (!type && value === decl.initializer) return decl;
        declChanged = true;
        return factory.updateVariableDeclaration(
          decl,
          decl.name,
          decl.exclamationToken,
          type,
          value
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
      const source = annotator.sourceOf(stmt);
      if (stmt.type || !stmt.body || !source || !exported.has(source)) return stmt;
      const type = annotator.returnTypeFor(source);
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
      const source = annotator.sourceOf(stmt);
      if (!source || !exported.has(source)) return stmt;
      let membersChanged = false;
      const members = stmt.members.map((member) => {
        const updated = annotator.annotateMember(member);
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
      const source = annotator.sourceOf(stmt);
      if (!source) return stmt;
      const typeOf = () => checker.getTypeAtLocation(source.expression);
      const { type, value } = annotator.annotated(source, typeOf, stmt.expression);
      if (!type && value === stmt.expression) return stmt;
      changed = true;
      return factory.updateExportAssignment(
        stmt,
        stmt.modifiers,
        // `export default <expr>` declares `_default` with the expression's type.
        type
          ? factory.createAsExpression(factory.createParenthesizedExpression(value), type)
          : value
      );
    }
    return stmt;
  });
  return changed ? factory.updateSourceFile(expanded, statements) : expanded;
}

function withReturnType(
  node: ts.ArrowFunction | ts.FunctionExpression,
  type: ts.TypeNode
): ts.ArrowFunction | ts.FunctionExpression {
  const { factory } = ts;
  const { modifiers, typeParameters, parameters } = node;
  return ts.isArrowFunction(node)
    ? factory.updateArrowFunction(
        node,
        modifiers,
        typeParameters,
        parameters,
        type,
        node.equalsGreaterThanToken,
        node.body
      )
    : factory.updateFunctionExpression(
        node,
        modifiers,
        node.asteriskToken,
        node.name,
        typeParameters,
        parameters,
        type,
        node.body
      );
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

  /** The parse-tree node `node` was made from, if it is one of this file. */
  sourceOf<T extends ts.Node>(node: T): T | undefined {
    const parsed = ts.getParseTreeNode(node) as T | undefined;
    return parsed && !isSyntheticNode(parsed) && parsed.getSourceFile() === this.file
      ? parsed
      : undefined;
  }

  /**
   * The annotation for the declaration `source` of `value`, or else `value` with the return types
   * of the functions in it that have an inlined call.
   */
  annotated<T extends ts.Expression | undefined>(
    source: ts.Node,
    getType: () => ts.Type,
    value: T
  ): { type?: ts.TypeNode; value: T } {
    const type = this.typeFor(getType, source);
    return type ? { type, value } : { value: value && (this.annotateFunctions(value) as T) };
  }

  private annotateFunctions(node: ts.Node): ts.Node {
    const source = this.sourceOf(node);
    if (!source || !containsInlinedCall(source)) return node;
    if (ts.isClassElement(node)) return this.annotateMember(node);
    if (!ts.isArrowFunction(node) && !ts.isFunctionExpression(node)) {
      return ts.visitEachChild(node, (child) => this.annotateFunctions(child), undefined);
    }
    const type = node.type ? undefined : this.returnTypeFor(source as typeof node);
    return type ? withReturnType(node, type) : node;
  }

  /** A public member of a class or an object with an inferred type, annotated. */
  annotateMember(member: ts.ClassElement): ts.ClassElement {
    const source = this.sourceOf(member);
    if (!source) return member;
    const modifiers = ts.getCombinedModifierFlags(source as ts.Declaration);
    if (
      modifiers & ts.ModifierFlags.Private ||
      (source.name && ts.isPrivateIdentifier(source.name))
    ) {
      return member;
    }
    const { factory } = ts;
    if (ts.isMethodDeclaration(member) && !member.type) {
      const type = member.body && this.returnTypeFor(source as typeof member);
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
    if (ts.isGetAccessorDeclaration(member) && !member.type) {
      const type = this.returnTypeFor(source as typeof member);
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
    if (ts.isPropertyDeclaration(member) && !member.type) {
      const typeOf = () => this.checker.getTypeAtLocation((source as typeof member).name);
      const { type, value } = this.annotated(source, typeOf, member.initializer);
      if (!type && value === member.initializer) return member;
      return factory.updatePropertyDeclaration(
        member,
        member.modifiers,
        member.name,
        member.questionToken ?? member.exclamationToken,
        type,
        value
      );
    }
    return member;
  }

  /** The return type of `source`, as a type node: see {@link typeFor}. */
  returnTypeFor(source: ts.SignatureDeclaration): ts.TypeNode | undefined {
    return this.typeFor(() => {
      const signature = this.checker.getSignatureFromDeclaration(source);
      return signature ? this.checker.getReturnTypeOfSignature(signature) : undefined;
    }, source);
  }

  /**
   * `getType()` as a type node valid in the file of the declaration `source`, when that contains
   * an inlined call and the type isn't `any`; undefined otherwise, or when it can't be written there.
   */
  private typeFor(getType: () => ts.Type | undefined, source: ts.Node): ts.TypeNode | undefined {
    if (!containsInlinedCall(source)) return undefined;
    try {
      const type = getType();
      if (!type || type.flags & ts.TypeFlags.Any || writesImplicit(this.checker, type)) {
        return undefined;
      }
      // Written as this file can name it (core's portable-type-node.ts).
      const node = typeToPortableTypeNode(this.program, this.checker, this.file, type, source);
      return node && nameableAt(this.checker, node, source) ? node : undefined;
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
