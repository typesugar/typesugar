/**
 * The names JSDoc macro tags use, and the imports that makes used.
 *
 * A tag is text in a comment, so no walk of the AST finds the names in it and
 * TypeScript counts none of them as a use. Three readers need them: the import
 * cleanup (what may go once a tag has expanded), and the unused-import errors
 * of the check, in both check models. They all read them here, so they agree.
 */

import * as ts from "typescript";
import { deriveTagNames, isJSDocTagAtLineStart } from "./ast-utils.js";
import { isDeriveName } from "./decorator-macro.js";
import { globalRegistry } from "./registry.js";

/**
 * The names a JSDoc macro tag refers to by spelling them: the macro itself
 * (`tailrec`), the derives it lists (`@derive(Eq, Clone)`), and, for `@impl` /
 * `@instance`, the typeclass and every type in its text (`Show`, `Option` and
 * `Point` in `@impl Show<Option<Point>[]>`). This reads the tag's syntax, not
 * what any name means. Whether the tag is at a real tag position is the
 * caller's check ({@link isJSDocTagAtLineStart}).
 */
export function jsDocTagSpelledNames(tag: ts.JSDocTag): string[] {
  const macro = tag.tagName.text;
  if (macro === "derive" || macro === "deriving") return [macro, ...deriveTagNames(tag)];
  if (macro !== "impl" && macro !== "instance") return [macro];
  const comment =
    typeof tag.comment === "string" ? tag.comment : ts.getTextOfJSDocComment(tag.comment);
  return [macro, ...namesInTypeText(comment ?? "")];
}

/**
 * The names the type at the start of `text` refers to: `Show`, `std` and
 * `Point` for `Show<[std.Option, Point]>`. Property names, literals and any
 * prose after the type are not among them.
 */
function namesInTypeText(text: string): string[] {
  const parsed = ts.createSourceFile("tag.ts", `type _ = ${text.trim()}`, ts.ScriptTarget.Latest);
  const alias = parsed.statements[0];
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    let root: ts.Node | undefined = ts.isTypeReferenceNode(node)
      ? node.typeName
      : ts.isTypeQueryNode(node)
        ? node.exprName
        : undefined;
    while (root && ts.isQualifiedName(root)) root = root.left;
    if (root && ts.isIdentifier(root) && root.text) names.push(root.text);
    ts.forEachChild(node, visit);
  };
  if (alias && ts.isTypeAliasDeclaration(alias)) visit(alias.type);
  return names;
}

/**
 * Does a JSDoc macro tag in its file use the import binding `binding`? A name
 * in a tag's text does whatever module it comes from (the user's own type in
 * `@impl Show<Point>`). A tag's own name does only when the import is that
 * macro: `@deprecated` is documentation, and says nothing about an imported
 * `deprecated`. A namespace import never is used by one.
 */
export function isImportUsedByJSDocTag(binding: ts.Identifier): boolean {
  const parent = binding.parent;
  const named =
    (ts.isImportSpecifier(parent) ||
      ts.isImportClause(parent) ||
      ts.isImportEqualsDeclaration(parent)) &&
    parent.name === binding;
  if (!named) return false;
  const names = tagNamesOf(binding.getSourceFile());
  if (names.get(binding.text) === "text") return true;
  // A tag has the macro's name, also where its import has another one.
  const imported = ts.isImportSpecifier(parent) ? parent.propertyName : undefined;
  return names.get((imported ?? binding).text) === "tag" && isAttributeMacroImport(binding);
}

/**
 * Is `binding` a registered attribute macro, imported from one of typesugar's
 * packages or from the module that registers it? Decided by the import, never
 * by the tag's name alone.
 */
function isAttributeMacroImport(binding: ts.Identifier): boolean {
  if (!ts.isImportSpecifier(binding.parent)) return false;
  const from = binding.parent.parent.parent.parent.moduleSpecifier;
  if (!ts.isStringLiteral(from)) return false;
  const isFrom = (module: string): boolean =>
    from.text === module || from.text.startsWith(`${module}/`);
  const { text: name } = binding.parent.propertyName ?? binding;
  const isTypesugars = isFrom("typesugar") || from.text.startsWith("@typesugar/");
  // `@derive` is no registered macro.
  if (isTypesugars && isDeriveName(name)) return true;
  return globalRegistry
    .getCandidates(name, "attribute")
    .some((macro) => isTypesugars || (macro.module !== undefined && isFrom(macro.module)));
}

/** The names a file's JSDoc tags use, and how: as the tag, or in its text. */
type TagNames = ReadonlyMap<string, "tag" | "text">;

const tagNamesByFile = new WeakMap<ts.SourceFile, TagNames>();

/**
 * {@link TagNames} of `sourceFile`, on any declaration (a local function takes
 * `@tailrec` too) or member of a class or type, at a real tag position only:
 * prose or a fenced example that mentions `@derive Eq` uses nothing. Cached per
 * file, since it reads the file as written.
 */
function tagNamesOf(sourceFile: ts.SourceFile): TagNames {
  const cached = tagNamesByFile.get(sourceFile);
  if (cached) return cached;
  const names = new Map<string, "tag" | "text">();
  const visit = (node: ts.Node): void => {
    if (ts.isStatement(node) || ts.isClassElement(node) || ts.isTypeElement(node)) {
      for (const tag of ts.getJSDocTags(node)) {
        if (!isJSDocTagAtLineStart(tag)) continue;
        const [macro, ...inText] = jsDocTagSpelledNames(tag);
        if (!names.has(macro)) names.set(macro, "tag");
        for (const name of inText) names.set(name, "text");
      }
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sourceFile, visit);
  tagNamesByFile.set(sourceFile, names);
  return names;
}
