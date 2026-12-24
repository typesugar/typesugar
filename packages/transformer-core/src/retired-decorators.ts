/**
 * The decorators of macros that are written as JSDoc tags, reported as a
 * retired form (TS9232, PEP-070 D2) with the tag that does the same.
 *
 * What a decorator and a tag name comes from the file's imports; nothing here
 * goes by a list of names.
 */

import * as ts from "typescript";
import {
  isJSDocDeriveActive,
  isJSDocTagAtLineStart,
  isJSDocTagDecorator,
  isSyntheticNode,
  literalArgumentsTag,
  reportRetiredDecorators,
  type AttributeMacro,
  type MacroContext,
  type RetiredDecorator,
} from "@typesugar/core";
import type { AttributeSource } from "./attribute-dispatch.js";
import { lookupMacroByName } from "./import-resolution.js";
import { isMacroTagName } from "./macro-helpers.js";

/** Report the decorators of `node`, among the sources that ran, that have a JSDoc tag. */
export function reportDecoratorForms(
  ctx: Pick<MacroContext, "sourceFile" | "diagnostic">,
  node: ts.Node,
  expanded: readonly AttributeSource[]
): void {
  // TypeScript attaches no JSDoc to a class expression.
  if (isSyntheticNode(node) || ts.isClassExpression(node)) return;
  const retired: (RetiredDecorator & { macro?: AttributeMacro })[] = [];
  for (const source of expanded) {
    const { macro } = source;
    // Under its older name, it is that name's error first.
    if (source.macroName === "deriving" || macro?.renamedTo) continue;
    if (isSyntheticNode(source.decorator) || isJSDocTagDecorator(source.decorator)) continue;
    const written = macro ? tagOf(ctx.sourceFile, node, source, macro) : deriveTag(ctx, source);
    if (macro && macro.form !== "tag") {
      // Another package's macro: where its decorator is valid TypeScript, a
      // decorator is its author's choice.
      if (macro.form || !macro.module || ts.canHaveDecorators(node)) continue;
    }
    if (macro && isMember(node) && !macro.expandsTaggedMembers && !macro.checkMember) continue;
    retired.push({ decorator: source.decorator, name: source.macroName, macro, ...written });
  }
  // A tag is ignored beside a decorator of its macro, so they go together or not at all.
  const staying = new Set(retired.filter((r) => r.macro && !r.tag).map((r) => r.macro));
  for (const r of retired.filter((r) => r.tag && staying.has(r.macro))) {
    r.tag = undefined;
    r.help = `Another \`@${r.name}\` here can't be a tag, and a tag beside a decorator of its macro is ignored.`;
  }
  // In the order they are written.
  retired.sort((a, b) => a.decorator.pos - b.decorator.pos);
  reportRetiredDecorators(ctx, node, retired);
}

type Written = Pick<RetiredDecorator, "tag" | "help">;

function deriveTag(
  { sourceFile }: Pick<MacroContext, "sourceFile">,
  { args, macroName }: AttributeSource
): Written {
  const names = args.map((a) => (ts.isIdentifier(a) ? a.text : ""));
  if (names.length === 0 || names.includes("")) {
    return { help: "Name what to derive, as the file imports it: `@derive(Eq)`." };
  }
  const missing = names.filter((n) => !isJSDocDeriveActive(sourceFile, n));
  return missing.length > 0
    ? {
        help: `Import ${missing.join(", ")} in this file: a tag derives only what the file imports.`,
      }
    : { tag: `@${macroName}(${names.join(", ")})` };
}

/** The tag that runs `macro` as the decorator `source` does. */
function tagOf(
  sf: ts.SourceFile,
  node: ts.Node,
  source: AttributeSource,
  macro: AttributeMacro
): Written {
  const { macroName, args } = source;
  if (lookupMacroByName(sf, macroName, "attribute") !== macro || !isMacroTagName(sf, macroName)) {
    return {
      help: `Import something from "${macro.module}" in this file first: a tag counts only in a file that does.`,
    };
  }
  if (ts.getJSDocTags(node).some((t) => t.tagName.text === macroName && isJSDocTagAtLineStart(t))) {
    return {
      help: `The comment has a \`@${macroName}\` tag, which counts once the decorator is gone. Keep one of them.`,
    };
  }
  const tag = macro.takesTagArguments
    ? literalArgumentsTag(sf, macroName, args)
    : macroName === "impl"
      ? implTag(args)
      : args.length === 0
        ? `@${macroName}`
        : undefined;
  if (tag !== undefined) return { tag };
  return {
    help:
      macro.takesTagArguments || macro.form === "tag"
        ? "A tag can hold only names and literals."
        : `A \`@${macroName}\` tag passes no arguments to its macro. The macro's author can allow them.`,
  };
}

/** `@impl("Eq<Point>")` and `@impl(Eq, Point)` are `@impl Eq<Point>`. */
function implTag(args: readonly ts.Expression[]): string | undefined {
  const [first, second] = args.map((a) =>
    ts.isIdentifier(a) || ts.isStringLiteral(a) ? a.text : undefined
  );
  if (args.length === 0) return "@impl";
  const instance = args.length === 1 ? first : `${first}<${second}>`;
  if (first === undefined || (args.length > 1 && second === undefined)) return undefined;
  return /[\r\n@]|\*\//.test(instance!) ? undefined : `@impl ${instance}`;
}

/** A method, property, accessor, constructor or parameter. */
function isMember(node: ts.Node): boolean {
  return ts.isClassElement(node) || ts.isParameter(node);
}
