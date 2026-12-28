/**
 * JSDoc macro handling, decorator parsing/sorting, and derive expansion.
 *
 * Functions for detecting JSDoc macro tags, synthesizing decorators from
 * JSDoc comments, topologically sorting decorators, expanding derive macros,
 * and extracting type information for derive implementations.
 */

import * as ts from "typescript";

import {
  tryExpandGenericDerive,
  type DeriveMember,
  tryExtractSumType,
  describeSumTypeProblem,
  reportFieldUses,
  reportUnionProblem,
  type SumType,
  instanceScanner,
  resolveTypeclassNameAt,
  reportGenericDeriveFailure,
  getGenericDerivation,
  typeclassKeyOf,
  isTextOfImpl,
  type TypeclassKey,
} from "@typesugar/macros";

import {
  expandAttributeSources,
  sortSourcesByDependency,
  type AttributeDispatchHooks,
  type AttributeExpansion,
  type AttributeSource,
} from "./attribute-dispatch.js";
import {
  MacroContextImpl,
  type MacroDefinition,
  type AttributeMacro,
  DeriveTypeInfo,
  DeriveFieldInfo,
  DeriveVariantInfo,
  globalRegistry,
  globalResolutionScope,
  isInOptedOutScope,
  isMacroOptedOut,
  getSuggestionsForSymbol,
  formatSuggestionsMessage,
  addImportFixes,
  isSyntheticNode,
  topLevelNames,
  TS9060,
  TS9102,
  TS9104,
  isJSDocTagAtLineStart,
  jsDocTagPosition,
  textBesideTag,
  tagsOfEarlierComments,
  deriveTagNames,
  jsDocTagSpelledNames,
  readJSDocTagArguments,
  isDeriveName,
  deriveMacroAt,
  isJSDocDeriveActive,
  fileImportsModule,
  decoratorCallee,
  macroCalleeName,
  type MacroCallee,
  type TypeclassRef,
} from "@typesugar/core";

// Moved to @typesugar/core (the instance scanner in @typesugar/macros needs it
// too); re-exported here for existing importers.
export { isJSDocTagAtLineStart };

import { safeGetNodeText, isPrimitiveType, type VisitFn } from "./transformer-utils.js";
import {
  isMacroModuleSpecifier,
  lookupMacroByName,
  isMacroModuleImport,
  isMacroNameRegistered,
} from "./import-resolution.js";

// ---------------------------------------------------------------------------
// JSDoc macro tags
// ---------------------------------------------------------------------------

/** How typesugar uses a JSDoc tag. */
interface TagUse {
  /** The tag runs the attribute macro of its name, also in a file that doesn't import it. */
  readonly runs?: true;
  /**
   * Does the tag, with this text beside it, say something to the files that use the declaration,
   * as in a package's `.d.ts`? Unset: nothing reads it there.
   */
  readonly declares?: (text: string) => boolean;
  /**
   * Its package is optional, and the tag is an ordinary word of documentation too
   * (`@schema https://...`): someone else's while no macro of that name is registered.
   */
  readonly isOptional?: true;
}

const always = (): boolean => true;
const hasArguments = (text: string): boolean => text.startsWith("(");
/** `(Eq, Ord)`, or `Eq, Ord` and nothing more. */
const isDeriveList = (text: string): boolean =>
  hasArguments(text) || /^[\w$]+(\s*,\s*[\w$]+)*$/.test(text);
/** `@impl the caller frees it` is another tool's; `@impl Eq` can name only the typeclass. */
const isImplText = (text: string): boolean => isTextOfImpl(text) || /^[\w$]+$/.test(text);

/**
 * The JSDoc tags that typesugar reads. A tag of an attribute macro that a file has to import is
 * here only if a `.d.ts` keeps it.
 *
 * Add a tag here when you write code that reads it: a build that skipped it says so for the
 * tags in this list (TS9709), and is silently wrong for any other. `tests/tags-of-packages.test.ts`
 * finds one that a package of ours ships in its `.d.ts` files. No test finds one that code reads
 * and no package of ours ships.
 */
export const TYPESUGAR_TAGS: ReadonlyMap<string, TagUse> = new Map<string, TagUse>([
  ["typeclass", { runs: true, declares: always }],
  ["impl", { runs: true, declares: isImplText }],
  ["instance", { runs: true }],
  // These two have no attribute macro: both dispatchers special-case them.
  ["derive", { runs: true, declares: isDeriveList }],
  ["deriving", { runs: true, declares: isDeriveList }],
  ["extension", { runs: true }],
  ["reflect", { runs: true }],
  ["hkt", { runs: true }],
  ["adt", { runs: true }],
  ["tailrec", { runs: true }],
  ["schema", { runs: true, isOptional: true }],
  ["contract", { runs: true, isOptional: true }],

  ["opaque", { declares: always }],
  ["opaque-identity", { declares: always }],
  ["syntax-labels", { declares: always }],
  ["syntax-methods", { declares: always }],
  ["syntax-operators", { declares: always }],
  ["op", { declares: (text) => /^\W+$/.test(text) }],
  ["do-methods", { declares: always }],
  ["do-instance-module", { declares: always }],
  ["destructure", { declares: always }],
  ["column", { declares: (text) => /^\S+$/.test(text) }],
  ["refinement", { declares: always }],
  ["widens", { declares: always }],
  ["decidable", { declares: always }],
  ["frozen", { declares: always }],
  ["effect", { declares: hasArguments, isOptional: true }],
  ["pure", { declares: always, isOptional: true }],
  ["contractRequires", { declares: always }],
  ["contractEnsures", { declares: always }],
  ["contractStatus", { declares: always }],
  ["service", { declares: (text) => text === "", isOptional: true }],
  // `@since 1.4` is documentation.
  ["since", { declares: hasArguments, isOptional: true }],
  ["removed", { declares: hasArguments, isOptional: true }],
  ["renamed", { declares: hasArguments, isOptional: true }],
  ["defaultValue", { declares: hasArguments, isOptional: true }],
]);

/** Those that run the attribute macro of the same name ({@link TagUse.runs}). */
export const JSDOC_MACRO_TAGS: ReadonlySet<string> = new Set(
  [...TYPESUGAR_TAGS].flatMap(([name, { runs }]) => (runs ? [name] : []))
);

/** Is a tag called `name` of a package that isn't loaded, and so someone else's? */
export const isOfMissingPackage = (name: string): boolean =>
  !!TYPESUGAR_TAGS.get(name)?.isOptional && !isMacroNameRegistered(name, "attribute");

/** The SourceFile a (parsed) node belongs to, or undefined for a synthetic node. */
function sourceFileOf(node: ts.Node): ts.SourceFile | undefined {
  let n: ts.Node | undefined = ts.getOriginalNode(node);
  while (n && !ts.isSourceFile(n)) n = n.parent;
  return n;
}

/**
 * The attribute-macro name a JSDoc tag dispatches, if any: a built-in tag from
 * {@link JSDOC_MACRO_TAGS}, or -- for third-party attribute macros (docs
 * start #6) -- a registered attribute macro of the same name whose `module`
 * this file imports (`import "my-macros"`, `import { logged } from
 * "my-macros"`, or a subpath). The import requirement keeps ordinary
 * documentation tags inert in files that never asked for such a macro; the
 * caller still applies the line-start rule and the function-target check.
 *
 * Reads the file's own `import` declarations, which are never synthesized
 * mid-pass, and the macro registry, which macro packages populate at load
 * time -- so no same-pass-visibility concern (CLAUDE.md).
 */
export function jsDocTagMacroName(tag: ts.JSDocTag, node: ts.Node): string | undefined {
  const name = tag.tagName.text;
  const file = sourceFileOf(node);
  if (!isMacroTagName(file, name)) return undefined;
  const macro = lookupMacroByName(file, name, "attribute");
  const isRemoved = macro?.kind === "attribute" && macro.form === "retired";
  return isRemoved && !isRemovedFormTag(file, tag, macro, node) ? undefined : name;
}

/**
 * Is `tag` a use of the removed macro of its name, and not documentation?
 * `@instance` is a tag of JSDoc itself, and `@contract callers hold the lock`
 * or `@layer infrastructure` is prose. A file that imports no macro package
 * uses none, unless the function has a labeled block: `/** @contract *\/` ran
 * one without an import, which must not stop without a word.
 */
function isRemovedFormTag(
  file: ts.SourceFile | undefined,
  tag: ts.JSDocTag,
  macro: AttributeMacro,
  node: ts.Node
): boolean {
  if (!file) return false;
  if (!importsMacroModule(file)) return !tag.comment && hasLabeledBlock(node);
  // `@instance Show<P>` had its instance as text.
  return !!macro.renamedTo || file.text[tag.tagName.end] === "(" || !tag.comment;
}

function hasLabeledBlock(node: ts.Node): boolean {
  const body = ts.isFunctionLike(node) ? (node as ts.FunctionLikeDeclaration).body : undefined;
  return (
    !!body &&
    ts.isBlock(body) &&
    body.statements.some((s) => ts.isLabeledStatement(s) && ts.isBlock(s.statement))
  );
}

/** Does `tag` of `node` run a macro, or get a message that it can't? */
export function isMacroTag(tag: ts.JSDocTag, node: ts.Node): boolean {
  const name = jsDocTagMacroName(tag, node);
  return name !== undefined && !isOfMissingPackage(name) && isJSDocTagAtLineStart(tag);
}

/** Does a tag called `name` run a macro in the file `sf`? See {@link jsDocTagMacroName}. */
export function isMacroTagName(sf: ts.SourceFile | undefined, name: string): boolean {
  if (JSDOC_MACRO_TAGS.has(name)) return true;
  // Several modules may register an attribute macro of this name (PEP-060
  // item 8): the file's imports pick one.
  const macro = lookupMacroByName(sf, name, "attribute");
  if (macro?.kind !== "attribute" || !macro.module || macro.form === "decorator") return false;
  return sf !== undefined && fileImportsModule(sf, macro.module);
}

export function isJSDocMacroTargetNode(
  node: ts.Node
): node is
  | ts.InterfaceDeclaration
  | ts.ClassDeclaration
  | ts.TypeAliasDeclaration
  | ts.VariableStatement
  | ts.VariableDeclaration
  | ts.FunctionDeclaration
  | ts.EnumDeclaration {
  return (
    // An enum carries no macro, but a `@derive` on one is reported (TS9102).
    ts.isEnumDeclaration(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isVariableStatement(node) ||
    ts.isVariableDeclaration(node)
  );
}

export function hasJSDocMacroTags(node: ts.Node): boolean {
  if (!isJSDocMacroTargetNode(node)) {
    return false;
  }

  const tags = ts.getJSDocTags(node);
  for (const tag of tags) {
    const name = jsDocTagMacroName(tag, node);
    if (name && isJSDocTagAtLineStart(tag)) return true;
  }
  return ignoredTags(node).length > 0;
}

/** The tags whose macro reads the text after them (`@impl Eq<Point>`): there it is no prose. */
const TAGS_WITH_TEXT: ReadonlySet<string> = new Set(["typeclass", "impl", "adt", "opaque"]);

/**
 * The macro tags that run nothing where they are, and why. They are reported,
 * since they may be meant: above the last comment, each that does something in
 * it; later on a line, one with its arguments (`a @pure function` is prose).
 * A built-in tag only in a file that imports a macro package: `@impl` and
 * `@extension` are words of other tools too.
 */
function ignoredTags(node: ts.Node): { tag: ts.JSDocTag; message: string }[] {
  const file = sourceFileOf(node);
  const tags = ts.getJSDocTags(node);
  const above = tagsOfEarlierComments(node);
  if (!file || tags.length + above.length === 0) return [];
  const isType =
    ts.isInterfaceDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isTypeAliasDeclaration(node);
  const hasList = (tag: ts.JSDocTag): boolean => file.text[tag.tagName.end] === "(";
  // As a decorator is written: `pure`, `cfgAttr("debug")`, `impl Eq<Point>`.
  const written = (tag: ts.JSDocTag): string => {
    const name = tag.tagName.text;
    if (hasList(tag)) {
      return file.text.slice(tag.tagName.pos, readJSDocTagArguments(tag).end ?? tag.end).trim();
    }
    return TAGS_WITH_TEXT.has(name) ? `${name} ${textBesideTag(tag)}` : name;
  };

  // What runs on the node: a tag that repeats it misses nothing.
  const running = new Set<string>();
  // An expansion may have written the decorator: `getText` throws on that.
  const textOf = (n: ts.Node): string => (isSyntheticNode(n) ? "" : n.getText(file));
  for (const tag of tags) {
    if (!isJSDocTagAtLineStart(tag)) continue;
    if (!isDeriveName(tag.tagName.text)) running.add(written(tag));
    else for (const name of deriveTagNames(tag)) running.add(`derive ${name}`);
  }
  for (const { expression } of (ts.canHaveDecorators(node) && ts.getDecorators(node)) || []) {
    const isDerive =
      ts.isCallExpression(expression) &&
      ts.isIdentifier(expression.expression) &&
      isDeriveName(expression.expression.text);
    if (!isDerive) running.add(textOf(expression));
    else for (const name of expression.arguments) running.add(`derive ${textOf(name)}`);
  }

  const mayBeMeant = (tag: ts.JSDocTag, isAbove: boolean): boolean => {
    const name = jsDocTagMacroName(tag, node);
    // Any other tag has a name only where the file imports its macro's package.
    if (!name || (JSDOC_MACRO_TAGS.has(name) && !importsMacroModule(file))) return false;
    if (isDeriveName(name)) {
      const names = deriveTagNames(tag);
      if (
        names.every((n) => running.has(`derive ${n}`)) ||
        isInOptedOutScope(file, node, globalResolutionScope, "derive")
      ) {
        return false;
      }
      return isAbove
        ? isType || (isJSDocMacroTargetNode(node) && !isDeriveProse(tag))
        : isType && !isDeriveProse(tag) && names.some((n) => isJSDocDeriveActive(file, n));
    }
    const macro = lookupMacroByName(file, name, "attribute");
    if (
      macro?.kind !== "attribute" ||
      running.has(written(tag)) ||
      isMacroOptedOut(file, node, macro)
    ) {
      return false;
    }
    if (!isAbove) return macro.takesTagArguments === true;
    const runsHere =
      isJSDocMacroTargetNode(node) ||
      macro.checkMember !== undefined ||
      (macro.expandsTaggedMembers === true && ts.isClassElement(node));
    // `@effect of the change`, `@pure helpers only below`: that is prose.
    return runsHere && (hasList(tag) || TAGS_WITH_TEXT.has(name) || textBesideTag(tag) === "");
  };
  // `@cfgAttr("see @effect(io)")`: only text, in the list of the tag before it.
  const isInList = (tag: ts.JSDocTag): boolean =>
    tags.some((t) => t.pos < tag.pos && (readJSDocTagArguments(t).end ?? 0) > tag.pos);

  const spelled = (tag: ts.JSDocTag) => `@${tag.tagName.text}${hasList(tag) ? "(...)" : ""}`;
  return [
    ...tags
      .filter(
        (tag) =>
          hasList(tag) &&
          jsDocTagPosition(tag) === "mid-line" &&
          mayBeMeant(tag, false) &&
          !isInList(tag)
      )
      .map((tag) => ({
        tag,
        message:
          `${spelled(tag)} is ignored here: a macro's tag must start a line of the comment. ` +
          `Put it on a line of its own, or put it in backticks if it is only a mention.`,
      })),
    ...above
      .filter((tag) => isJSDocTagAtLineStart(tag) && mayBeMeant(tag, true))
      .map((tag) => ({
        tag,
        message:
          `${spelled(tag)} is ignored here: TypeScript reads only the last of the comments ` +
          `above a declaration. Move the tag to that one, or delete it.`,
      })),
  ];
}

/** The attribute macro `name` is in `file`, if it takes arguments in a tag. */
function tagArgumentsMacro(
  file: ts.SourceFile | undefined,
  name: string
): AttributeMacro | undefined {
  const macro = lookupMacroByName(file, name, "attribute");
  return macro?.kind === "attribute" && macro.takesTagArguments ? macro : undefined;
}

/**
 * Run `checkMember` of each macro that a class member or object-literal
 * property names in a JSDoc tag. Which macro a tag names is decided as for a
 * declaration ({@link jsDocTagMacroName}). The member is checked as the user
 * wrote it, since a macro on its class may have rebuilt it.
 *
 * On a class member, a macro with `expandsTaggedMembers` expands as its
 * decorator does. Returns the member that replaces `node`, if one does.
 */
export function applyMemberTags(
  ctx: MacroContextImpl,
  verbose: boolean,
  node: ts.Node,
  /** Receives the names of the tags whose macro ran, for cleanupMacroImports. */
  appliedTagNames: Set<string>,
  recordExpansion?: AttributeDispatchHooks["recordExpansion"]
): ts.Node | undefined {
  const member = ts.getOriginalNode(node);
  if (
    !(ts.isClassElement(member) || ts.isPropertyAssignment(member)) ||
    isSyntheticNode(member) ||
    isInOptedOutScope(ctx.sourceFile, member, globalResolutionScope, "macros")
  ) {
    return undefined;
  }
  const sources: AttributeSource[] = [];
  for (const { tag, message } of ignoredTags(member)) ctx.reportWarning(tag, message);
  for (const tag of ts.getJSDocTags(member)) {
    const name = jsDocTagMacroName(tag, member);
    if (!name || !isJSDocTagAtLineStart(tag)) continue;
    const macro = lookupMacroByName(ctx.sourceFile, name, "attribute");
    if (macro && macro.kind === "attribute" && !isMacroOptedOut(ctx.sourceFile, member, macro)) {
      macro.checkMember?.(ctx, member);
      if (macro.checkMember || macro.expandsTaggedMembers) appliedTagNames.add(name);
      // `/** @instance */` on a member is JSDoc's own tag.
      const isRemoved = macro.form === "retired" && !macro.renamedTo;
      if (!(macro.expandsTaggedMembers || isRemoved) || !ts.isClassElement(member)) continue;
      const args = literalTagArgs(ctx, tag, name);
      if (args) sources.push({ ...tagSource(ctx, tag, name, args, member), macro });
    }
  }
  if (sources.length === 0) return undefined;
  const { target } = expandAttributeSources(ctx, verbose, node, node, sources, {
    recordExpansion,
  });
  return target === node ? undefined : target;
}

/** A JSDoc tag on `optOutAt`, as a source for the shared dispatcher (attribute-dispatch.ts). */
function tagSource(
  ctx: MacroContextImpl,
  tag: ts.JSDocTag,
  macroName: string,
  args: ts.Expression[],
  optOutAt: ts.Node
): AttributeSource {
  const decorator = createSyntheticDecorator(ctx, tag, macroName, args);
  const isDerive = isDeriveName(macroName);
  return { macroName, isDerive, args, decorator, reportAt: tag, optOutAt };
}

// ---------------------------------------------------------------------------
// JSDoc macro expansion
// ---------------------------------------------------------------------------

export interface JSDocExpansionOut {
  /** Statements to visit: macros in them have not expanded yet. */
  visitExtras?: ReadonlySet<ts.Statement>;
  /** File-local names the applied tags spelled, for cleanupMacroImports. */
  appliedTagNames?: readonly string[];
  /** Did the macro of the contract block run? */
  ranBlock?: boolean;
}

/** The macros a declaration's JSDoc tags run, as sources for the shared dispatcher. */
export interface JSDocSources extends Required<Pick<AttributeDispatchHooks, "accepts">> {
  sources: AttributeSource[];
  /** What the tags are applied to: of a `const`, its (first) declaration. */
  target: ts.Declaration;
  /** File-local names the tags that ran spelled, for cleanupMacroImports. */
  appliedTagNames(expansion: AttributeExpansion): readonly string[];
}

/**
 * Reports the tags that run nothing, so call it once for each node.
 *
 * What one of `decorators` runs, a tag doesn't run again: `/** @reflect so that
 * the form can list its fields *\/` above `@reflect` documents it.
 */
export function jsDocSources(
  ctx: MacroContextImpl,
  node: ts.Node,
  decorators: readonly AttributeSource[] = []
): JSDocSources | undefined {
  if (isInOptedOutScope(ctx.sourceFile, node, globalResolutionScope, "macros")) {
    return undefined;
  }

  if (!isJSDocMacroTargetNode(node)) {
    return undefined;
  }

  let targetDecl: ts.Declaration;
  if (ts.isVariableStatement(node)) {
    if (node.declarationList.declarations.length === 0) {
      return undefined;
    }
    targetDecl = node.declarationList.declarations[0];
  } else {
    targetDecl = node;
  }
  const isTypeTarget =
    ts.isInterfaceDeclaration(targetDecl) ||
    ts.isClassDeclaration(targetDecl) ||
    ts.isTypeAliasDeclaration(targetDecl);

  const sources: AttributeSource[] = [];
  const tagOf = new Map<AttributeSource, ts.JSDocTag>();
  // A derive that did not apply used no import.
  const inactiveDerives = new Set<string>();
  const derived = new Set(
    decorators.flatMap((d) => (d.isDerive ? d.args.filter(ts.isIdentifier) : [])).map((a) => a.text)
  );
  for (const { tag, message } of ignoredTags(node)) ctx.reportWarning(tag, message);
  for (const tag of ts.getJSDocTags(node)) {
    const macroName = jsDocTagMacroName(tag, node);
    if (!macroName) continue;
    // Prose / fenced-example / nested-comment mentions are not triggers.
    if (!isJSDocTagAtLineStart(tag)) continue;

    let args: ts.Expression[];
    let macro: AttributeMacro | undefined;
    let prose: boolean | undefined;
    const isDerive = isDeriveName(macroName);
    if (isDerive) {
      const tagArgs = parseJSDocMacroArgs(ctx, tag, macroName);
      // Import-scoped like every other trigger (PEP-052): only the derivables
      // the file imports or declares apply (isJSDocDeriveActive, the gate
      // every reader of the tag shares).
      args = tagArgs.filter(
        (a) => !ts.isIdentifier(a) || isJSDocDeriveActive(ctx.sourceFile, a.text)
      );
      const inactive = tagArgs.filter((a) => !args.includes(a));
      for (const a of inactive) if (ts.isIdentifier(a)) inactiveDerives.add(a.text);
      prose = isDeriveProse(tag);
      if (
        inactive.length > 0 &&
        (isTypeTarget || !prose) &&
        importsMacroModule(ctx.sourceFile) &&
        !isInOptedOutScope(ctx.sourceFile, node, globalResolutionScope, "derive")
      ) {
        // A file that uses typesugar most likely forgot the import; in one
        // that doesn't, the tag is someone else's and is left alone silently.
        // Documentation of a derive (prose after the list, on a const) too.
        reportInactiveJSDocDerive(ctx, tag, inactive);
      }
      args = args.filter((a) => !ts.isIdentifier(a) || !derived.has(a.text));
      if (args.length === 0) continue;
      for (const a of args) if (ts.isIdentifier(a)) derived.add(a.text);
    } else {
      // An enum carries no other macro tag.
      if (ts.isEnumDeclaration(targetDecl)) {
        ctx.reportWarning(
          tag,
          `JSDoc macro tag @${tag.tagName.text} is not supported on an enum and was ignored.`
        );
        continue;
      }
      const literals = literalTagArgs(ctx, tag, macroName);
      if (!literals) continue;
      args = literals;
      macro = lookupMacroByName(ctx.sourceFile, macroName, "attribute") as
        | AttributeMacro
        | undefined;
      if (!macro && !isOfMissingPackage(macroName)) {
        ctx.reportWarning(tag, `Unknown JSDoc macro tag @${tag.tagName.text}`);
      }
      if (macro && decorators.some((d) => d.macro === macro)) {
        if (args.length > 0) {
          const name = `@${tag.tagName.text}`;
          ctx.reportWarning(
            tag,
            `${name}(...) is ignored here: the declaration has a ${name} decorator too, and only ` +
              `that runs. Write both as tags, or both as decorators.`
          );
        }
        continue;
      }
    }
    const source = { ...tagSource(ctx, tag, macroName, args, node), macro, prose };
    sources.push(source);
    tagOf.set(source, tag);
  }
  if (sources.length === 0) return undefined;

  return {
    sources,
    target: targetDecl,
    // A function declaration only dispatches attribute macros that declare
    // "function" as a valid target (@extension, @tailrec); anything else
    // (`/** @typeclass */ function f`) is reported, not silently dropped.
    accepts: (source, macro, target) => {
      const tag = tagOf.get(source);
      if (tag && ts.isFunctionDeclaration(target) && !macro.validTargets.includes("function")) {
        reportUnsupportedOnFunction(ctx, tag);
        return false;
      }
      return true;
    },
    appliedTagNames: ({ unhandled }) =>
      sources
        .filter((source) => !unhandled.includes(source))
        .flatMap((source) => jsDocTagSpelledNames(tagOf.get(source)!))
        .filter((name) => !inactiveDerives.has(name)),
  };
}

export function tryExpandJSDocMacros(
  ctx: MacroContextImpl,
  verbose: boolean,
  node: ts.Node,
  /** The transformer's expansion tracker, when it keeps one. */
  recordExpansion?: AttributeDispatchHooks["recordExpansion"],
  /**
   * Receives the extra statements macros returned (not derive output), which
   * the caller visits so macros inside them expand, as for a decorator, and
   * the names the applied tags spelled (`jsDocTagSpelledNames`).
   */
  out?: JSDocExpansionOut,
  /** The macro of a function's contract block, to run with those of the tags. */
  block?: AttributeSource
): ts.Node | ts.Node[] | undefined {
  const tags = jsDocSources(ctx, node);
  if (!tags) return undefined;
  const { sources, target, accepts } = tags;
  const expansion = expandAttributeSources(ctx, verbose, target, target, sources, {
    block,
    accepts,
    recordExpansion,
  });

  const currentNode = expansion.target as ts.Declaration;
  const results = expansion.extras;
  if (out) {
    out.visitExtras = expansion.visitExtras;
    out.appliedTagNames = tags.appliedTagNames(expansion);
    out.ranBlock = expansion.ranBlock;
  }
  const wasExpanded = currentNode !== target || results.length > 0;
  if (!wasExpanded) {
    return undefined;
  }

  if (ts.isVariableStatement(node)) {
    const factory = ctx.factory;
    const updatedDecl = currentNode as ts.VariableDeclaration;
    const updatedDeclList = factory.updateVariableDeclarationList(node.declarationList, [
      updatedDecl,
      ...node.declarationList.declarations.slice(1),
    ]);
    const updatedStmt = factory.updateVariableStatement(node, node.modifiers, updatedDeclList);
    return results.length > 0 ? [updatedStmt, ...results] : updatedStmt;
  }

  return results.length > 0 ? [currentNode, ...results] : currentNode;
}

/** Does `sourceFile` import typesugar or another registered macro package? */
function importsMacroModule(sourceFile: ts.SourceFile): boolean {
  return sourceFile.statements.some(
    (stmt) => ts.isImportDeclaration(stmt) && isMacroModuleImport(stmt)
  );
}

/** Does the file import something of a macro package that `@derive` could name? */
function importsTypeclass(ctx: MacroContextImpl): boolean {
  const { sourceFile, typeChecker, program } = ctx;
  return sourceFile.statements.some((stmt) => {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) return false;
    const named = stmt.importClause?.namedBindings;
    return (
      isMacroModuleSpecifier(stmt.moduleSpecifier.text) &&
      !!named &&
      ts.isNamedImports(named) &&
      named.elements.some((e) => resolveTypeclassNameAt(typeChecker, e.name.text, stmt, program))
    );
  });
}

function reportInactiveJSDocDerive(
  ctx: MacroContextImpl,
  tag: ts.JSDocTag,
  inactive: readonly ts.Expression[]
): void {
  const names = inactive.map((a) => (ts.isIdentifier(a) ? a.text : "?"));
  const list = names.join(", ");
  const missing = inactive.filter(ts.isIdentifier).map((a) => ({ name: a.text, typeOnly: true }));
  const notInScope = ctx.diagnostic(TS9060).at(tag).withArgs({ name: list });
  notInScope.note(
    `@derive ${list} was ignored: ${names.length === 1 ? `'${list}' is` : "they are"} not ` +
      `imported or declared in this file. A JSDoc @derive applies only to a derivable the ` +
      `file imports from its package (\`import type { Eq } from "typesugar"\`), so ` +
      `another tool's @derive tag is never taken for typesugar's.`
  );
  // Import only names that are not already something else here.
  const taken = topLevelNames(ctx.sourceFile);
  if (missing.length === inactive.length && !missing.some((n) => taken.has(n.name))) {
    const fixes = addImportFixes(ctx.program, ctx.sourceFile, missing);
    // Importing the name turns the derive on. Where the file derives nothing
    // of typesugar's yet, the tag may be another tool's.
    const mayBeAnothers = !importsTypeclass(ctx);
    for (const fix of fixes) {
      notInScope.fix(mayBeAnothers ? { ...fix, safe: false } : fix);
    }
  }
  notInScope.emit();
}

/**
 * A `@derive(...)` line followed by prose, `@derive(Read) — derives a Read
 * instance`, is documentation of a derive macro (written on the macro's
 * `const`), not a request to derive: its argument list is followed by more
 * text. Only consulted where `@derive` can't apply (TS9102); on a type
 * declaration the tag derives as before.
 */
function isDeriveProse(tag: ts.JSDocTag): boolean {
  const comment =
    typeof tag.comment === "string" ? tag.comment : ts.getTextOfJSDocComment(tag.comment);
  const text = (comment ?? "").trim();
  // The unparenthesized form, `@derive Eq, Clone`: anything but a name list is prose.
  if (!text.startsWith("(")) return !/^([A-Za-z_$][\w$]*(\s*,\s*[A-Za-z_$][\w$]*)*)?$/.test(text);
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return text.slice(i + 1).trim().length > 0;
  }
  return false;
}

/**
 * TS9102 for `@derive` on something that is not a type declaration. On a
 * variable, the help points at what the author likely wanted: the type's own
 * declaration, or `derived<TC<T>>()` for a type they don't own.
 */
export function reportDeriveOnNonType(
  ctx: MacroContextImpl,
  at: ts.Node,
  args: readonly ts.Expression[],
  target: ts.Node
): void {
  const names = args.filter(ts.isIdentifier).map((a) => a.text);
  const typeclass = names.join(", ") || "...";
  const first = names[0] ?? "Eq";
  const builder = ctx.diagnostic(TS9102).at(at).withArgs({ typeclass });
  if (ts.isVariableDeclaration(target) || ts.isVariableStatement(target)) {
    builder
      .note("@derive was ignored: this is a variable, and a variable has no fields to derive from.")
      .help(
        `Put @derive(${typeclass}) on the declaration of the variable's type, or, for a type ` +
          `you don't own, declare its instance: \`export const instance = derived<${first}<Type>>();\``
      );
  } else {
    const what = ts.isFunctionDeclaration(target)
      ? "a function"
      : ts.isEnumDeclaration(target)
        ? "an enum, whose values are numbers or strings (compared and copied as they are)"
        : "not a type declaration";
    builder
      .note(`@derive was ignored: this is ${what}.`)
      .help(`Put @derive(${typeclass}) on an interface, class or type alias.`);
  }
  builder.emit();
}

function reportUnsupportedOnFunction(ctx: MacroContextImpl, tag: ts.JSDocTag): void {
  ctx.reportWarning(
    tag,
    `JSDoc macro tag @${tag.tagName.text} is not supported on a function declaration and was ignored.`
  );
}

// ---------------------------------------------------------------------------
// JSDoc argument parsing
// ---------------------------------------------------------------------------

/**
 * The arguments a tag passes to its macro; undefined when they hold something a
 * tag can't pass, which is reported there. The macro is then not run: it would
 * run without what was written. Whether a tag has arguments is the macro's to
 * say (`takesTagArguments`): `@impl Show<Point>` and `@tailrec (see below)` don't.
 */
function literalTagArgs(
  ctx: MacroContextImpl,
  tag: ts.JSDocTag,
  macroName: string
): ts.Expression[] | undefined {
  const macro = tagArgumentsMacro(ctx.sourceFile, macroName);
  if (!macro) return parseJSDocMacroArgs(ctx, tag, macroName);
  const { args, problem } = readJSDocTagArguments(tag);
  if (!problem) return [...args];
  const { message, reason } = problem;
  const advice = macro.tagArgumentsAdvice;
  const decorator =
    `For any other expression, write @${tag.tagName.text} as a decorator on a class or class member, ` +
    `or use a function call.`;
  ctx.reportError(
    problem.at,
    !reason
      ? message
      : advice
        ? `${reason} ${advice}`
        : macro.form === "tag"
          ? message
          : `${message} ${decorator}`
  );
  return undefined;
}

export function parseJSDocMacroArgs(
  ctx: MacroContextImpl,
  tag: ts.JSDocTag,
  macroName: string
): ts.Expression[] {
  const comment =
    typeof tag.comment === "string" ? tag.comment : ts.getTextOfJSDocComment(tag.comment);

  const trimmed = comment?.trim() ?? "";

  // A tag whose text is read here belongs in TAGS_WITH_TEXT too.
  switch (macroName) {
    case "typeclass":
      if (!trimmed) return [];
      try {
        JSON.parse(trimmed);
        return [ctx.factory.createStringLiteral(trimmed)];
      } catch {
        return [];
      }

    case "impl":
      if (!trimmed) return [];
      return [ctx.factory.createStringLiteral(trimmed)];

    case "derive":
    case "deriving":
      // @derive Eq, Clone or @derive (Show, Eq, Ord): only the leading list
      // is read, never prose after it (the shared parser, deriveTagNames).
      return deriveTagNames(tag).map((name) => ctx.factory.createIdentifier(name));

    default:
      return [];
  }
}

export function createSyntheticDecorator(
  ctx: MacroContextImpl,
  tag: ts.JSDocTag,
  macroName: string,
  args: ts.Expression[]
): ts.Decorator {
  const factory = ctx.factory;

  let expression: ts.Expression;
  if (args.length === 0) {
    expression = factory.createIdentifier(macroName);
  } else {
    expression = factory.createCallExpression(factory.createIdentifier(macroName), undefined, args);
  }

  const decorator = factory.createDecorator(expression);
  return ts.setTextRange(decorator, tag);
}

// ---------------------------------------------------------------------------
// Decorator parsing and sorting
// ---------------------------------------------------------------------------

/** `macroName` is as written, without what it is a member of: `derive` for `@T.derive(Eq)`. */
export function parseDecorator(decorator: ts.Decorator): {
  macroName: string;
  args: ts.Expression[];
  callee: MacroCallee | undefined;
} {
  const callee = decoratorCallee(decorator);
  if (!callee) return { macroName: "", args: [], callee };
  const { expression } = decorator;
  const args = ts.isCallExpression(expression) ? [...expression.arguments] : [];
  return { macroName: macroCalleeName(callee), args, callee };
}

export function sortDecoratorsByDependency(decorators: readonly ts.Decorator[]): ts.Decorator[] {
  const parsed = decorators.map((decorator) => ({ decorator, ...parseDecorator(decorator) }));
  const sf = decorators.length > 0 ? sourceFileOf(decorators[0]) : undefined;
  // The file's imports pick among same-named macros of different modules (PEP-060 item 8).
  const macroOf = (name: string) =>
    lookupMacroByName(sf, name, "attribute") ?? lookupMacroByName(sf, name, "derive");
  return sortSourcesByDependency(parsed, ({ macroName }) =>
    macroName ? macroOf(macroName)?.expandAfter : undefined
  ).map((p) => p.decorator);
}

// ---------------------------------------------------------------------------
// Derive dependency sorting
// ---------------------------------------------------------------------------

/**
 * `args` of a `@derive(...)` in the order they must expand: after every
 * derive another one depends on. A derive macro's dependencies are its
 * `expandAfter` names; a typeclass derivation's are its strategy's
 * `dependsOn` typeclasses (std's `Ord` after `Eq`), matched against the
 * other arguments by identity through `typeclassOf` (the typeclass each
 * argument's name resolves to at the annotated declaration). Without
 * `typeclassOf` only derive macros' dependencies apply. `macrosOf` gives the
 * derive macros that an argument may mean.
 */
export function sortDeriveArgsByDependency(
  args: ts.Expression[],
  typeclassOf?: (arg: ts.Identifier) => TypeclassRef | undefined,
  macrosOf: (arg: ts.Identifier) => readonly (MacroDefinition | undefined)[] = (arg) =>
    ["", "TC"].map((suffix) => lookupMacroByName(sourceFileOf(arg), arg.text + suffix, "derive"))
): ts.Expression[] {
  const identArgs = args.filter(ts.isIdentifier);
  if (identArgs.length < 2) return [...args];

  const nameToIndex = new Map<string, number>();
  const keys: Array<TypeclassKey | undefined> = [];
  const macros = args.map((a) =>
    ts.isIdentifier(a) ? macrosOf(a).filter((m) => m !== undefined) : []
  );
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (ts.isIdentifier(a)) nameToIndex.set(a.text, i);
    // `expandAfter` has the macro's own name, which the file may import under another.
    for (const macro of macros[i]) nameToIndex.set(macro.name, i);
    const ref = ts.isIdentifier(a) ? typeclassOf?.(a) : undefined;
    keys.push(ref ? typeclassKeyOf(ref) : undefined);
  }

  let hasDeps = false;
  const n = args.length;
  const inDegree = new Array<number>(n).fill(0);
  const adj: number[][] = [];
  for (let i = 0; i < n; i++) adj.push([]);

  for (let i = 0; i < n; i++) {
    const a = args[i];
    if (!ts.isIdentifier(a)) continue;
    const deps = macros[i].flatMap((macro) => macro.expandAfter ?? []);

    const depIdxs = new Set<number>();
    for (const dep of deps) {
      const depIdx = nameToIndex.get(dep);
      if (depIdx !== undefined) depIdxs.add(depIdx);
    }
    const key = keys[i];
    const strategy = key ? getGenericDerivation(key) : undefined;
    for (const dep of strategy?.dependsOn ?? []) {
      const depIdx = keys.findIndex((k) => k?.module === dep.module && k.name === dep.name);
      if (depIdx >= 0 && depIdx !== i) depIdxs.add(depIdx);
    }

    for (const depIdx of depIdxs) {
      adj[depIdx].push(i);
      inDegree[i]++;
      hasDeps = true;
    }
  }

  if (!hasDeps) return [...args];

  const queue: number[] = [];
  for (let i = 0; i < n; i++) {
    if (inDegree[i] === 0) queue.push(i);
  }

  const sorted: ts.Expression[] = [];
  while (queue.length > 0) {
    queue.sort((a, b) => a - b);
    const idx = queue.shift()!;
    sorted.push(args[idx]);
    for (const next of adj[idx]) {
      inDegree[next]--;
      if (inDegree[next] === 0) queue.push(next);
    }
  }

  if (sorted.length < n) {
    return [...args];
  }

  return sorted;
}

// ---------------------------------------------------------------------------
// Derive decorator expansion
// ---------------------------------------------------------------------------

/**
 * Recursively set the source map range on a node and all its descendants.
 * Used for macro-generated statements whose leaf nodes lack real positions
 * (synthetic/derived AST), so the printer's source map maps them back to
 * the originating decorator instead of leaving them unmapped.
 */
function setSourceMapRangeDeep<T extends ts.Node>(node: T, original: ts.Node): T {
  const range = ts.getSourceMapRange(original);
  function visit(n: ts.Node): void {
    ts.setSourceMapRange(n, range);
    ts.forEachChild(n, visit);
  }
  visit(node);
  return node;
}

/**
 * Expand `@derive(...args)` on `node`: the statements to put after it. The
 * instances derived for a type in a function go to `members` instead, which the
 * caller writes with `withDeriveMembers`, once for all the type's derives.
 */
export function expandDeriveDecorator(
  ctx: MacroContextImpl,
  verbose: boolean,
  decorator: ts.Decorator,
  node: ts.Node,
  args: ts.Expression[],
  members: DeriveMember[]
): ts.Statement[] | undefined {
  if (
    !ts.isInterfaceDeclaration(node) &&
    !ts.isClassDeclaration(node) &&
    !ts.isTypeAliasDeclaration(node)
  ) {
    reportDeriveOnNonType(ctx, decorator, args, node);
    return undefined;
  }

  // What each argument's name means at the annotated declaration, by
  // identity (PEP-060 item 13): the typeclass picks the derivation strategy,
  // its dependencies and checks; the name as written is the companion member.
  const typeclasses = new Map<ts.Identifier, TypeclassRef | undefined>();
  const typeclassOf = (arg: ts.Identifier): TypeclassRef | undefined => {
    if (typeclasses.has(arg)) return typeclasses.get(arg);
    let tc: TypeclassRef | undefined;
    try {
      tc = resolveTypeclassNameAt(ctx.typeChecker, arg.text, node, ctx.program);
    } catch (error) {
      ctx.reportWarning(
        arg,
        `@derive(${arg.text}): couldn't resolve the typeclass with the type checker ` +
          `(${error instanceof Error ? error.message : String(error)}); no derivation applies.`
      );
    }
    typeclasses.set(arg, tc);
    return tc;
  };

  // The derive macro that an argument means, by the file's import of its name.
  const macroOf = (arg: ts.Identifier, suffix = "") =>
    deriveMacroAt(ctx.typeChecker, arg.text, node, {
      suffix,
      byName: (name) => lookupMacroByName(ctx.sourceFile, name, "derive"),
    });

  const sortedArgs = sortDeriveArgsByDependency(args, typeclassOf, (arg) => [
    macroOf(arg),
    macroOf(arg, "TC"),
  ]);
  const statements: ts.Statement[] = [];
  const typeInfo = extractTypeInfo(ctx, node);
  const typeName = node.name?.text ?? "Anonymous";

  for (const arg of sortedArgs) {
    if (!ts.isIdentifier(arg)) {
      ctx.reportError(arg, "derive arguments must be identifiers");
      continue;
    }

    const deriveName = arg.text;
    // A JSDoc @derive's names are identifiers made from the tag's text, with
    // no position: report at the type's name instead of the top of the file.
    const at = isSyntheticNode(arg) ? (node.name ?? node) : arg;

    // 1. Check for a registered derive macro (code-gen derives)
    const deriveMacro = macroOf(arg);
    if (deriveMacro) {
      if (verbose) {
        console.log(`[typesugar] Expanding derive macro: ${deriveName}`);
      }

      try {
        const result = ctx.hygiene.withScope(() => deriveMacro.expand(ctx, node, typeInfo));
        for (const stmt of result) {
          statements.push(setSourceMapRangeDeep(stmt, decorator));
        }
      } catch (error) {
        ctx.reportError(at, `Derive macro expansion failed: ${error}`);
      }
      continue;
    }

    // Diagnostic checks for typeclass derivation (applies to both builtin and generic paths)

    const typeclass = typeclassOf(arg);
    const strategy = typeclass ? getGenericDerivation(typeclass) : undefined;
    // Clone's checks go by the fields that a declaration writes without `get`.
    const fields = typeInfo.fields.filter((f) => {
      const decl = f.symbol?.declarations?.[0];
      return !strategy?.readsType || (decl && !ts.isAccessor(decl));
    });

    // Check for empty types (no fields to derive from)
    if (fields.length === 0 && !ts.isTypeAliasDeclaration(node)) {
      ctx.diagnostic(TS9104).at(at).withArgs({ typeclass: deriveName, type: typeName }).emit();
      continue;
    }

    // Check for a union whose members nothing tells apart
    // (a strategy that reads only the tag takes members that share one).
    if (ts.isTypeAliasDeclaration(node)) {
      const problem = describeSumTypeProblem(ctx, node, strategy?.readsOnlyTag);
      if (problem) {
        reportUnionProblem(ctx, at, deriveName, typeName, problem);
        continue;
      }
    }

    // 2. A GenericDerivation strategy for the typeclass's declaration
    try {
      const genericExpansion = typeclass
        ? tryExpandGenericDerive(ctx, typeclass, deriveName, typeName, node)
        : null;
      if (genericExpansion && typeclass) {
        if (verbose) {
          console.log(
            `[typesugar] Auto-deriving via GenericDerivation: ${deriveName} for ${typeName}`
          );
        }
        for (const stmt of genericExpansion.statements) {
          statements.push(setSourceMapRangeDeep(stmt, decorator));
        }
        const { member } = genericExpansion;
        if (member) {
          members.push({ ...member, value: setSourceMapRangeDeep(member.value, decorator) });
        }
        // Same-pass fix (PEP-052/task #30): the companion is
        // `${typeName}.${deriveName}` (see tryExpandGenericDerive), spliced
        // only into the transformer's OUTPUT tree, never into
        // `ctx.sourceFile.statements`, so operator/method-sugar resolution
        // (which scans the pre-transform source) can never see it on its own.
        // Registering it here makes it visible to a LATER use site in the same
        // file (e.g. `p1 === p2` after `@derive(Eq) class Point`).
        if (typeInfo.type) {
          reportFieldUses(ctx, at, typeclass, typeInfo.type, genericExpansion.fields);
          instanceScanner.registerSynthesized(ctx.program, ctx.sourceFile.fileName, {
            typeclassName: typeclass.name,
            typeclass: typeclass.symbol,
            typeclassModule: typeclass.symbol ? undefined : typeclass.module,
            forType: typeInfo.type,
            forTypeString: typeName,
            exportName: `${typeName}.${deriveName}`,
            sourceModule: ctx.sourceFile.fileName,
            detectedVia: "derived",
            origin: ts.getOriginalNode(node),
          });
        }
        continue;
      }
    } catch (error) {
      reportGenericDeriveFailure(ctx, at, deriveName, error);
      continue;
    }

    // 3. Check for a "{Name}TC" derive macro (typeclass derive convention)
    const tcDeriveMacro = macroOf(arg, "TC");
    if (tcDeriveMacro) {
      if (verbose) {
        console.log(`[typesugar] Expanding typeclass derive macro: ${deriveName}TC`);
      }
      try {
        const result = ctx.hygiene.withScope(() => tcDeriveMacro.expand(ctx, node, typeInfo));
        for (const stmt of result) {
          statements.push(setSourceMapRangeDeep(stmt, decorator));
        }
      } catch (error) {
        ctx.reportError(at, `Typeclass derive macro expansion failed: ${error}`);
      }
      continue;
    }

    // 4. Nothing found — provide import suggestions
    const suggestions = getSuggestionsForSymbol(deriveName);
    const suggestionMsg = formatSuggestionsMessage(suggestions);
    const elsewhere = derivesNamed(deriveName, topLevelNames(ctx.sourceFile));
    const why = typeclass
      ? `'${deriveName}' is a typeclass of ${typeclassKeyOf(typeclass)?.module ?? "an unknown module"} ` +
        `with no derivation registered for it (a derivation applies to a typeclass by ` +
        `the module that declares it)` +
        (elsewhere
          ? `. ${elsewhere}`
          : `, and not a registered derive macro or typeclass derive macro ('${deriveName}TC').`)
      : (elsewhere ??
        `Not a registered derive macro or typeclass derive macro ('${deriveName}TC'), ` +
          `and '${deriveName}' names no typeclass in scope here: import the typeclass ` +
          `(\`import type\` is enough), e.g. from "@typesugar/std" or "typesugar".`);
    const message = suggestionMsg
      ? `Unknown derive: '${deriveName}'. ${why}\n\n${suggestionMsg}`
      : `Unknown derive: '${deriveName}'. ${why}`;
    ctx.reportError(at, message);
  }

  return statements.length > 0 ? functionsFirst(statements) : undefined;
}

/**
 * The packages that have a derive macro `name`, for a file whose `name` isn't
 * one of theirs, and what to write to use it. Undefined when there are none.
 * `bound` has the names that the file already gives a meaning.
 */
function derivesNamed(name: string, bound: ReadonlySet<string>): string | undefined {
  const uses = new Map<string, string>();
  for (const [suffix, macros] of [
    ["", globalRegistry.getCandidates(name, "derive")],
    ["TC", globalRegistry.getCandidates(`${name}TC`, "derive")],
  ] as const) {
    for (const { module, exportName } of macros) {
      if (!module) continue;
      const exported = suffix || !exportName ? name : exportName;
      const free = bound.has(exported) ? `${exported}Derive` : exported;
      const specifier = free === exported ? exported : `${exported} as ${free}`;
      uses.set(
        module,
        `\`import type { ${specifier} } from "${module}"\` and \`@derive(${free})\``
      );
    }
  }
  if (uses.size === 0) return undefined;
  return (
    `There is a derive macro '${name}' in ${[...uses.keys()].join(" and ")}, but this file ` +
    `doesn't import it from there. To use it, write ${[...uses.values()].join(", or ")}.`
  );
}

/**
 * Derive output with its function declarations first. A derive may emit a
 * function named like the type (`@derive(Destructure)`'s `function Point`)
 * and another a companion `namespace Point` (`@derive(Eq)`); they merge only
 * when the function comes first (TS2434). Function declarations are hoisted,
 * so moving them up changes nothing at run time. Stable otherwise.
 */
export function functionsFirst<T extends ts.Node>(nodes: T[]): T[] {
  return [
    ...nodes.filter((n) => ts.isFunctionDeclaration(n)),
    ...nodes.filter((n) => !ts.isFunctionDeclaration(n)),
  ];
}

// ---------------------------------------------------------------------------
// Type info extraction for derives
// ---------------------------------------------------------------------------

export function extractTypeInfo(
  ctx: MacroContextImpl,
  node: ts.InterfaceDeclaration | ts.ClassDeclaration | ts.TypeAliasDeclaration
): DeriveTypeInfo {
  const name = node.name?.text ?? "Anonymous";
  const typeParameters = node.typeParameters ? Array.from(node.typeParameters) : [];

  let type: ts.Type;
  try {
    type = ctx.typeChecker.getTypeAtLocation(node);
  } catch (e) {
    // Degrading to zero fields changes generated output (e.g. an Eq that
    // compares nothing), so the user must see it (CLAUDE.md rule 3).
    ctx.reportWarning(
      node,
      `could not resolve the type of '${name}' (${e instanceof Error ? e.message : String(e)}); ` +
        `derived code will see no fields`
    );
    return {
      name,
      fields: [],
      typeParameters,
      type: undefined as unknown as ts.Type,
      kind: "product",
    };
  }

  if (ts.isTypeAliasDeclaration(node)) {
    const sumInfo = tryExtractSumType(ctx, node);
    if (sumInfo) {
      return extractSumTypeInfo(ctx, node, name, typeParameters, type, sumInfo);
    }
  }

  if (ts.isTypeAliasDeclaration(node) && isPrimitiveType(type)) {
    return { name, fields: [], typeParameters, type, kind: "primitive" };
  }

  // A union whose members nothing tells apart: a derive macro must not take its
  // common fields for all of them.
  const kind = type.isUnion() ? "sum" : "product";
  const variants = kind === "sum" ? [] : undefined;

  const fields: DeriveFieldInfo[] = [];
  let properties: ts.Symbol[];
  try {
    properties = ctx.typeChecker.getPropertiesOfType(type);
  } catch (e) {
    ctx.reportWarning(
      node,
      `could not list the properties of '${name}' (${e instanceof Error ? e.message : String(e)}); ` +
        `derived code will see no fields`
    );
    return { name, fields: [], typeParameters, type, kind, variants };
  }

  let isRecursive = false;
  for (const prop of properties) {
    // `Record<"n", T>`'s have none.
    const decl: ts.Declaration | undefined = prop.getDeclarations()?.[0];

    // Skip methods, and a class's accessors, which hold nothing of their own.
    // An interface's `get x(): T` declares a field, and so does `Pick<C, "x">`.
    if (
      decl &&
      (ts.isMethodDeclaration(decl) ||
        ts.isMethodSignature(decl) ||
        ((prop.flags & ts.SymbolFlags.Accessor) !== 0 &&
          ts.isAccessor(decl) &&
          ts.isClassLike(decl.parent)))
    ) {
      continue;
    }

    let propType: ts.Type;
    let propTypeString: string;
    try {
      propType = decl
        ? ctx.typeChecker.getTypeOfSymbolAtLocation(prop, decl)
        : ctx.typeChecker.getTypeOfSymbol(prop);
      propTypeString = ctx.typeChecker.typeToString(propType);
    } catch {
      propType = type;
      propTypeString = "unknown";
    }

    if (propTypeString === name || propTypeString.includes(`${name}<`)) {
      isRecursive = true;
    }

    const optional = (prop.flags & ts.SymbolFlags.Optional) !== 0;
    const readonly =
      decl && (ts.isPropertyDeclaration(decl) || ts.isPropertySignature(decl))
        ? (decl.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword) ?? false)
        : false;

    fields.push({
      name: prop.name,
      typeString: propTypeString,
      type: propType,
      optional,
      readonly,
      symbol: prop,
    });
  }

  return { name, fields, typeParameters, type, kind, variants, isRecursive };
}

function extractSumTypeInfo(
  ctx: MacroContextImpl,
  node: ts.TypeAliasDeclaration,
  name: string,
  typeParameters: ts.TypeParameterDeclaration[],
  type: ts.Type,
  sumInfo: SumType
): DeriveTypeInfo {
  const variants: DeriveVariantInfo[] = [];
  let isRecursive = false;

  for (const variantInfo of sumInfo.variants) {
    const memberType = variantInfo.type;
    const fields: DeriveFieldInfo[] = [];

    try {
      const props = ctx.typeChecker.getPropertiesOfType(memberType);
      for (const prop of props) {
        if (prop.name === sumInfo.discriminant) continue;

        const decl: ts.Declaration | undefined = prop.getDeclarations()?.[0];
        let propType: ts.Type;
        let propTypeString: string;
        try {
          propType = decl
            ? ctx.typeChecker.getTypeOfSymbolAtLocation(prop, decl)
            : ctx.typeChecker.getTypeOfSymbol(prop);
          propTypeString = ctx.typeChecker.typeToString(propType);
        } catch {
          propType = memberType;
          propTypeString = "unknown";
        }

        if (propTypeString === name || propTypeString.includes(`${name}<`)) {
          isRecursive = true;
        }

        const optional = (prop.flags & ts.SymbolFlags.Optional) !== 0;
        const readonly =
          decl && (ts.isPropertyDeclaration(decl) || ts.isPropertySignature(decl))
            ? (decl.modifiers?.some((m) => m.kind === ts.SyntaxKind.ReadonlyKeyword) ?? false)
            : false;

        fields.push({
          name: prop.name,
          typeString: propTypeString,
          type: propType,
          optional,
          readonly,
          symbol: prop,
        });
      }
    } catch (e) {
      ctx.reportWarning(
        node,
        `could not list the fields of variant '${variantInfo.tag}' of '${name}' ` +
          `(${e instanceof Error ? e.message : String(e)}); derived code will see no fields`
      );
    }

    variants.push({
      tag: variantInfo.tag,
      typeName: variantInfo.typeName,
      fields,
    });
  }

  return {
    name,
    fields: [],
    typeParameters,
    type,
    kind: "sum",
    variants,
    discriminant: sumInfo.discriminant,
    isRecursive,
  };
}
