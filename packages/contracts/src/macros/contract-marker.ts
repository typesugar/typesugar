/**
 * The marker `@contract` is retired (TS9232): the labels of the blocks are
 * enough, once the file imports them. The fix deletes every marker of the
 * file and the import of its name.
 */

import * as ts from "typescript";
import {
  forEachDescendant,
  importEdit,
  isJSDocTagAtLineStart,
  isProgramFile,
  isSyntheticNode,
  joinTouchingEdits,
  packageNameOfSourceFile,
  removeImportEdit,
  removeJsDocTagEdit,
  replaceNodeEdit,
  reportRetiredName,
  tagsNamed,
  usesOfImport,
  type DiagnosticFix,
  type FixEdit,
  type MacroContext,
} from "@typesugar/core";
import { contractLabelKindIn, contractLabelsByOwnName } from "../parser/contract-block.js";

const SYNTAX_MODULE = "@typesugar/contracts/syntax";

/** Warn about the marker of `target`, if it has one: `decorator` may stand for its labels alone. */
export function reportRetiredContractMarker(
  ctx: MacroContext,
  decorator: ts.Decorator,
  target: ts.Declaration
): void {
  const marker = isSyntheticNode(decorator)
    ? ts
        .getJSDocTags(ts.getOriginalNode(target))
        .find((tag) => tag.tagName.text === "contract" && isJSDocTagAtLineStart(tag))
    : decorator;
  if (!marker) return;
  reportRetiredName(ctx, marker, "@contract", () => {
    const fix = removeMarkersFix(ctx);
    const imported = fix?.edits.some((e) => e.newText.includes(SYNTAX_MODULE));
    return {
      form: "`@contract`",
      instead: "delete it, the `requires:` and `ensures:` blocks are enough",
      help: imported
        ? `The fix imports "${SYNTAX_MODULE}", which also makes contracts of the blocks in the ` +
          "functions of this file that have no `@contract`."
        : `Delete it, and import "${SYNTAX_MODULE}" if nothing else in the file imports the labels.`,
      fix,
    };
  });
}

function removeMarkersFix(ctx: MacroContext): DiagnosticFix | undefined {
  if (!isProgramFile(ctx)) return undefined;
  const { sourceFile } = ctx;
  const specifiers = contractImports(ctx);
  const decorators = specifiers.flatMap((s) =>
    usesOfImport(ctx, s).flatMap((use) => decoratorOf(use) ?? [])
  );
  const tags = tagsNamed(sourceFile, "contract");
  const marked = new Set<ts.Node>([
    ...decorators.map((d) => d.parent),
    // On a class member the tag does nothing.
    ...tags.map((t) => t.parent.parent).filter((node) => !ts.isClassElement(node)),
  ]);

  const edits: FixEdit[] = decorators.map((d) => {
    const end = d.end + /^\s*/.exec(sourceFile.text.slice(d.end))![0].length;
    return { file: sourceFile.fileName, start: d.getStart(sourceFile), end, newText: "" };
  });
  for (const tag of tags) {
    const edit = removeJsDocTagEdit(sourceFile, tag);
    if (!edit) return undefined;
    edits.push(edit);
  }
  if (edits.length === 0) return undefined;

  // A marked function reads the labels under their own names without an
  // import. Unmarked, it needs one, which goes for every such label of the
  // file: those that are no contracts today, too.
  const [contracts, others] = labelsByOwnName(ctx, marked);
  const added = contracts > 0 ? importEdit(sourceFile, SYNTAX_MODULE, []) : undefined;
  let isPlaced = false;
  for (const specifier of specifiers) {
    if (!usesOfImport(ctx, specifier).every((use) => decoratorOf(use) !== undefined)) continue;
    const removal = removeImportEdit(sourceFile, specifier);
    if (!removal) continue;
    const clause = specifier.parent.parent;
    // In the place of the import that goes: after it would be in the removed text.
    if (added && !isPlaced && isAlone(specifier)) {
      isPlaced = true;
      const { start, end } = replaceNodeEdit(clause.parent, "", sourceFile)!;
      edits.push({ ...added, start, end, newText: added.newText.trim() });
    } else {
      edits.push(removal);
    }
  }
  if (added && !isPlaced) edits.push(added);
  return {
    id: "remove-contract-marker",
    description: added
      ? `Import "${SYNTAX_MODULE}" and remove @contract`
      : "Remove @contract from this file",
    preferred: true,
    safe: !(added && others > 0),
    edits: joinTouchingEdits(edits),
  };
}

/** The file's import specifiers for this package's `contract`. */
function contractImports({ sourceFile, typeChecker }: MacroContext): ts.ImportSpecifier[] {
  const found: ts.ImportSpecifier[] = [];
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const named = statement.importClause?.namedBindings;
    if (!named || !ts.isNamedImports(named)) continue;
    for (const specifier of named.elements) {
      const symbol = typeChecker.getSymbolAtLocation(specifier.name);
      const target =
        symbol && symbol.flags & ts.SymbolFlags.Alias
          ? typeChecker.getAliasedSymbol(symbol)
          : undefined;
      const file = target?.declarations?.[0]?.getSourceFile();
      const isMarker =
        target?.name === "contract" &&
        file &&
        packageNameOfSourceFile(file) === "@typesugar/contracts";
      if (isMarker) found.push(specifier);
    }
  }
  return found;
}

/** The decorator whose name is `use`: `@contract` or `@contract()`. */
function decoratorOf(use: ts.Identifier): ts.Decorator | undefined {
  const { parent } = use;
  const outer = ts.isCallExpression(parent) && parent.expression === use ? parent.parent : parent;
  return ts.isDecorator(outer) ? outer : undefined;
}

/** Is it all that its import declaration imports? */
function isAlone(specifier: ts.ImportSpecifier): boolean {
  return specifier.parent.elements.length === 1 && !specifier.parent.parent.name;
}

/**
 * How many labels of the file have a contract block's own name without an
 * import: those that the marker of a function in `marked` makes contracts of,
 * and the others.
 */
function labelsByOwnName(ctx: MacroContext, marked: ReadonlySet<ts.Node>): [number, number] {
  const counts: [number, number] = [0, 0];
  forEachDescendant(ctx.sourceFile, (node) => {
    if (!ts.isLabeledStatement(node)) return;
    const label = node.label.text;
    if (!contractLabelsByOwnName(label) || ctx.labelBinding(label)) return;
    const fn = ts.findAncestor(node, ts.isFunctionLike) as ts.FunctionDeclaration | undefined;
    const isContract = fn && marked.has(fn) && contractLabelKindIn(ctx, fn.body)(label);
    counts[isContract ? 0 : 1]++;
  });
  return counts;
}
