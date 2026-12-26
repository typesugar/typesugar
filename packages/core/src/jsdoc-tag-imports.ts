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
 * (`tailrec`), the derives it lists (`@derive(Eq, Clone)`), and, for
 * `@impl`, the typeclass and every type in its text (`Show`, `Option` and
 * `Point` in `@impl Show<Option<Point>[]>`). This reads the tag's syntax, not
 * what any name means. Whether the tag is at a real tag position is the
 * caller's check ({@link isJSDocTagAtLineStart}).
 */
export function jsDocTagSpelledNames(tag: ts.JSDocTag): string[] {
  return [...new Set([tag.tagName.text, ...namesInTag(tag).map(({ name }) => name)])];
}

/** A name in the text of a tag, and what it can mean there. */
interface NameInTag {
  readonly name: string;
  readonly meaning: ts.SymbolFlags;
}
const TYPE_NAME = ts.SymbolFlags.Type | ts.SymbolFlags.Namespace;
const VALUE_NAME = ts.SymbolFlags.Value | ts.SymbolFlags.Namespace;

function namesInTag(tag: ts.JSDocTag): NameInTag[] {
  const macro = tag.tagName.text;
  if (macro === "derive" || macro === "deriving") {
    // A typeclass, or a macro of the user's. Each by itself: a nearer value `Eq` hides no type.
    return deriveTagNames(tag).flatMap((name) =>
      [TYPE_NAME, VALUE_NAME].map((meaning) => ({ name, meaning }))
    );
  }
  if (macro !== "impl") return [];
  const comment =
    typeof tag.comment === "string" ? tag.comment : ts.getTextOfJSDocComment(tag.comment);
  return namesInTypeText(comment ?? "");
}

/**
 * The names the type at the start of `text` refers to: `Show`, `std` and
 * `Point` for `Show<[std.Option, Point]>`. Property names, literals and any
 * prose after the type are not among them.
 */
function namesInTypeText(text: string): NameInTag[] {
  const parsed = ts.createSourceFile("tag.ts", `type _ = ${text.trim()}`, ts.ScriptTarget.Latest);
  const alias = parsed.statements[0];
  const names: NameInTag[] = [];
  const visit = (node: ts.Node): void => {
    let root: ts.Node | undefined = ts.isTypeReferenceNode(node)
      ? node.typeName
      : ts.isTypeQueryNode(node)
        ? node.exprName
        : undefined;
    while (root && ts.isQualifiedName(root)) root = root.left;
    if (root && ts.isIdentifier(root) && root.text) {
      names.push({ name: root.text, meaning: ts.isTypeQueryNode(node) ? VALUE_NAME : TYPE_NAME });
    }
    ts.forEachChild(node, visit);
  };
  if (alias && ts.isTypeAliasDeclaration(alias)) visit(alias.type);
  return names;
}

/**
 * Does a JSDoc macro tag in its file use the import binding `binding`? A name
 * in a tag's text does where it means that import, whatever module it comes from
 * (the user's own type in `@impl Show<Point>`): not `import Item = Shop.Item` for
 * a tag inside `Shop`. A tag's own name does only when the import is that
 * macro: `@deprecated` is documentation, and says nothing about an imported
 * `deprecated`. A namespace import never is used by one.
 */
export function isImportUsedByJSDocTag(binding: ts.Identifier, checker: ts.TypeChecker): boolean {
  const parent = binding.parent;
  const named =
    (ts.isImportSpecifier(parent) ||
      ts.isImportClause(parent) ||
      ts.isImportEqualsDeclaration(parent)) &&
    parent.name === binding;
  if (!named) return false;
  const { tags, inText } = tagNamesOf(binding.getSourceFile());
  const isBinding = ({ name, meaning, at }: NameInTag & { at: ts.Node }): boolean => {
    if (name !== binding.text) return false;
    const symbol = checker.resolveName(name, at, meaning, /* excludeGlobals */ true);
    return !!symbol?.declarations?.includes(parent);
  };
  if (inText.some(isBinding)) return true;
  // A tag has the macro's name, also where its import has another one.
  const imported = ts.isImportSpecifier(parent) ? parent.propertyName : undefined;
  return tags.has((imported ?? binding).text) && isAttributeMacroImport(binding);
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

/** The names that a file's JSDoc tags use. */
interface TagNames {
  /** Of the tags themselves. */
  readonly tags: ReadonlySet<string>;
  /** In the text of one, `at` the declaration that has it. */
  readonly inText: readonly (NameInTag & { readonly at: ts.Node })[];
}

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
  const tags = new Set<string>();
  const inText: (NameInTag & { at: ts.Node })[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStatement(node) || ts.isClassElement(node) || ts.isTypeElement(node)) {
      for (const tag of ts.getJSDocTags(node)) {
        if (!isJSDocTagAtLineStart(tag)) continue;
        tags.add(tag.tagName.text);
        inText.push(...namesInTag(tag).map((name) => ({ ...name, at: node })));
      }
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sourceFile, visit);
  const names = { tags, inText };
  tagNamesByFile.set(sourceFile, names);
  return names;
}
