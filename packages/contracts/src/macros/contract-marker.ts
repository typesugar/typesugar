/**
 * The marker `@contract` is retired (TS9232): the labels of the blocks are
 * enough, once the file imports them. The fix deletes every marker of the
 * file and the import of its name.
 */

import * as ts from "typescript";
import {
  importEdit,
  isJSDocTagAtLineStart,
  isProgramFile,
  isSyntheticNode,
  joinTouchingEdits,
  labeledStatementsIn,
  moduleSpecifierLiteral,
  packageNameOfSourceFile,
  printFixNode,
  removeImportEdit,
  removeJsDocTagEdit,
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

type ContractFunction = ts.FunctionDeclaration | ts.MethodDeclaration;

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
    ...tags.map((t) => t.parent.parent),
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
  // import. Unmarked, it needs one, which goes for the whole file.
  const functions = contractFunctionsIn(sourceFile);
  const needsImport = functions.some((fn) => marked.has(fn) && hasUnimportedBlocks(ctx, fn));
  const activates = functions.some((fn) => !marked.has(fn) && hasUnimportedBlocks(ctx, fn));
  const unused = specifiers.filter((s) =>
    usesOfImport(ctx, s).every((use) => decoratorOf(use) !== undefined)
  );
  let added = needsImport ? importEdit(sourceFile, SYNTAX_MODULE, []) : undefined;
  for (const specifier of unused) {
    const declaration = specifier.parent.parent.parent;
    // In the place of the import that goes: after it would be in the removed text.
    if (added && specifier.parent.elements.length === 1 && !declaration.importClause?.name) {
      const replaced = ts.factory.createImportDeclaration(
        undefined,
        undefined,
        moduleSpecifierLiteral(sourceFile, SYNTAX_MODULE)
      );
      added = {
        file: sourceFile.fileName,
        start: declaration.getStart(sourceFile),
        end: declaration.end,
        newText: printFixNode(replaced, sourceFile),
      };
      continue;
    }
    const edit = removeImportEdit(sourceFile, specifier);
    if (edit) edits.push(edit);
  }
  if (added) edits.push(added);
  return {
    id: "remove-contract-marker",
    description: added
      ? `Import "${SYNTAX_MODULE}" and remove @contract`
      : "Remove @contract from this file",
    preferred: true,
    safe: !(needsImport && activates),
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

function contractFunctionsIn(sourceFile: ts.SourceFile): ContractFunction[] {
  const functions: ContractFunction[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) functions.push(node);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return functions;
}

/** Has `fn` contract blocks whose label the file doesn't import? */
function hasUnimportedBlocks(ctx: MacroContext, fn: ContractFunction): boolean {
  if (!fn.body) return false;
  const kindOf = contractLabelKindIn(ctx, fn.body);
  for (const { label } of labeledStatementsIn(fn.body)) {
    if (
      contractLabelsByOwnName(label.text) &&
      kindOf(label.text) &&
      !ctx.labelBinding(label.text)
    ) {
      return true;
    }
  }
  return false;
}
