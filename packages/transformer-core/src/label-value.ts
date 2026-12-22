/**
 * Values of labeled blocks (PEP-066 §1): run a labeled-block macro, and give
 * the value of one in expression position to the statement that reads it.
 *
 * `@typesugar/transformer`'s arrow-comprehension-preprocess.ts puts such a
 * block in statement position and has the next statement read its value
 * through a tag:
 *
 *   (x) => { sum: { … } return __labelvalue_0; }
 *   sum: { … } const r = __labelvalue_0;
 *
 * The transformer declares the tag (`const __labelvalue_0 = <value>;`), then
 * collapses the pair back to `=> <value>`, `return <value>`, `const r =
 * <value>` and `export default <value>`. Macros see none of this: they
 * return an expression from `expandExpression`. The block and the reading
 * statement are siblings of the container being visited, so nothing is looked
 * up in a snapshot.
 */

import * as ts from "typescript";
import {
  globalResolutionScope,
  isLabelValueTag,
  mayContainLabelValueTag,
  type LabeledBlockMacro,
  type MacroContextImpl,
} from "@typesugar/core";

/** What a labeled-block macro made of one block. */
export interface LabeledBlockExpansion {
  /** The replacement; includes the main block itself when the macro declined (D1). */
  statements: ts.Statement[];
  /** The macro produced a value that nothing reads (TS9222). */
  discarded: boolean;
}

const errorCount = (ctx: MacroContextImpl) =>
  ctx.getDiagnostics().filter((d) => d.severity === "error").length;

/**
 * Expand `main` with `macro`. With a `slot` (the tag the next statement
 * reads), the macro's `expandExpression` fills it. Without one, `expand` is
 * used when the macro has it, else the expression becomes a statement.
 */
export function expandLabeledBlock(
  ctx: MacroContextImpl,
  macro: LabeledBlockMacro,
  main: ts.LabeledStatement,
  continuation: ts.LabeledStatement | undefined,
  slot?: string
): LabeledBlockExpansion {
  const { factory } = ctx;
  if (macro.expandExpression && (slot !== undefined || !macro.expand)) {
    const errorsBefore = errorCount(ctx);
    const value = ctx.hygiene.withScope(() => macro.expandExpression!(ctx, main, continuation));
    if (!value) {
      if (errorCount(ctx) === errorsBefore) {
        ctx.reportError(
          main,
          `The ${macro.name} macro produced no value for '${main.label.text}:' and did not say why.`
        );
      }
      return { statements: [main], discarded: false };
    }
    if (slot === undefined) {
      return { statements: [factory.createExpressionStatement(value)], discarded: true };
    }
    const declaration = factory.createVariableDeclaration(slot, undefined, undefined, value);
    return {
      statements: [
        factory.createVariableStatement(
          undefined,
          factory.createVariableDeclarationList([declaration], ts.NodeFlags.Const)
        ),
      ],
      discarded: false,
    };
  }

  const result = ctx.hygiene.withScope(() => macro.expand!(ctx, main, continuation));
  const statements = Array.isArray(result) ? result : [result];
  return {
    statements,
    discarded:
      macro.valueProducing === true &&
      statements.length === 1 &&
      ts.isExpressionStatement(statements[0]),
  };
}

/** The tag the first non-empty statement from `from` on reads, if it reads one. */
export function valueSlotAt(statements: readonly ts.Statement[], from: number): string | undefined {
  let i = from;
  while (i < statements.length && ts.isEmptyStatement(statements[i])) i++;
  const next = statements[i];
  if (!next) return undefined;
  let read: ts.Expression | undefined;
  if (ts.isReturnStatement(next) || ts.isExportAssignment(next)) {
    read = next.expression;
  } else if (ts.isVariableStatement(next)) {
    read = next.declarationList.declarations[0]?.initializer;
  }
  return read && ts.isIdentifier(read) && isLabelValueTag(read.text) ? read.text : undefined;
}

/** `const <tag> = <init>;`, as {@link expandLabeledBlock} declares a tag. */
function filledSlot(stmt: ts.Statement): { name: string; init: ts.Expression } | undefined {
  if (!ts.isVariableStatement(stmt) || stmt.modifiers?.length) return undefined;
  const decls = stmt.declarationList.declarations;
  if (decls.length !== 1) return undefined;
  const d = decls[0];
  if (!ts.isIdentifier(d.name) || !isLabelValueTag(d.name.text)) return undefined;
  if (!d.initializer || d.type) return undefined;
  return { name: d.name.text, init: d.initializer };
}

/**
 * The `E` of a block `{ const <tag> = E; return <tag>; }` (empty statements
 * ignored), so the caller can write `=> E` or `return E`.
 */
export function labelValueReturnedBy(body: ts.Block): ts.Expression | undefined {
  const stmts = body.statements.filter((s) => !ts.isEmptyStatement(s));
  if (stmts.length !== 2) return undefined;
  const slot = filledSlot(stmts[0]);
  const ret = stmts[1];
  if (!slot || !ts.isReturnStatement(ret)) return undefined;
  return ret.expression && ts.isIdentifier(ret.expression) && ret.expression.text === slot.name
    ? slot.init
    : undefined;
}

/**
 * Collapse the declared tags of a statement list into the statements that
 * read them:
 *
 *   const <tag> = E;  <decl> x = <tag>;       →  <decl> x = E;
 *   const <tag> = E;  export default <tag>;   →  export default E;
 *
 * Each tag is read exactly once, in the statement right after the block, so
 * nothing else can refer to it. Returns the input array when there is
 * nothing to collapse.
 */
export function collapseLabelValues(
  factory: ts.NodeFactory,
  stmts: readonly ts.Statement[]
): ts.Statement[] {
  let out: ts.Statement[] | undefined;
  for (let i = 0; i < stmts.length; i++) {
    const stmt = stmts[i];
    const slot = filledSlot(stmt);
    let j = i + 1;
    while (slot && j < stmts.length && ts.isEmptyStatement(stmts[j])) j++;
    const next = slot ? stmts[j] : undefined;
    const merged = slot && next ? readValue(factory, next, slot.name, slot.init) : undefined;
    if (merged) {
      out ??= stmts.slice(0, i);
      out.push(merged);
      i = j;
    } else if (out) {
      out.push(stmt);
    }
  }
  return out ?? (stmts as ts.Statement[]);
}

function readValue(
  factory: ts.NodeFactory,
  next: ts.Statement,
  tag: string,
  init: ts.Expression
): ts.Statement | undefined {
  const isTag = (e: ts.Expression | undefined) => !!e && ts.isIdentifier(e) && e.text === tag;
  if (ts.isExportAssignment(next) && isTag(next.expression)) {
    return factory.updateExportAssignment(next, next.modifiers, init);
  }
  if (ts.isVariableStatement(next)) {
    const decls = next.declarationList.declarations;
    // Later declarators ran after the first one already, so they stay.
    const [d, ...rest] = decls;
    if (!isTag(d?.initializer)) return undefined;
    return factory.updateVariableStatement(
      next,
      next.modifiers,
      factory.updateVariableDeclarationList(next.declarationList, [
        factory.updateVariableDeclaration(d, d.name, d.exclamationToken, d.type, init),
        ...rest,
      ])
    );
  }
  return undefined;
}

/**
 * Report a tag the output reads but nothing declares: the block it stands
 * for was not expanded (macros are turned off in its scope, or it is directly
 * in a `case`), and the output
 * would throw at run time. A tag in `failed` belongs to an expansion that
 * already reported an error.
 */
export function reportUnfilledLabelValues(
  ctx: MacroContextImpl,
  output: readonly ts.Statement[],
  failed: ReadonlySet<string>
): void {
  if (!mayContainLabelValueTag(ctx.sourceFile.text)) return;
  const declared = new Set<string>(failed);
  const read = new Set<string>();
  const collect = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && isLabelValueTag(node.text)) {
      read.add(node.text);
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      isLabelValueTag(node.name.text)
    ) {
      declared.add(node.name.text);
      if (node.initializer) collect(node.initializer);
      return;
    }
    ts.forEachChild(node, collect);
  };
  output.forEach(collect);
  const unfilled = new Set([...read].filter((tag) => !declared.has(tag)));
  if (unfilled.size === 0) return;

  const report = (node: ts.Node): void => {
    if (
      ts.isBlock(node) ||
      ts.isSourceFile(node) ||
      ts.isModuleBlock(node) ||
      ts.isCaseOrDefaultClause(node)
    ) {
      node.statements.forEach((stmt, i) => {
        if (!ts.isLabeledStatement(stmt)) return;
        const tag = valueSlotAt(node.statements, i + 1);
        if (tag === undefined || !unfilled.delete(tag)) return;
        // The slot follows the continuation when there is one; only the main
        // block's label is one the file imports.
        const imported = globalResolutionScope.getLabelBinding(
          ctx.sourceFile.fileName,
          stmt.label.text
        );
        const previous = node.statements[i - 1];
        const main = !imported && previous && ts.isLabeledStatement(previous) ? previous : stmt;
        ctx.reportError(
          main,
          `'${main.label.text}:' is used as a value but was not expanded, so its value is missing. ` +
            (ts.isCaseOrDefaultClause(node)
              ? `Labeled blocks do not expand directly in a \`case\`: put braces around its statements.`
              : `Are macros turned off here ("use no typesugar")?`)
        );
      });
    }
    ts.forEachChild(node, report);
  };
  report(ctx.sourceFile);
}
