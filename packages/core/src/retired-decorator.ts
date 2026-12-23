/**
 * A decorator whose macro is written as a JSDoc tag (PEP-070 D2): what TS9232
 * says about it, and the fix that writes the tag.
 */

import * as ts from "typescript";
import {
  hasCommentInside,
  joinTouchingEdits,
  jsDocTagEdit,
  printFixNode,
  type DiagnosticFix,
  type FixEdit,
} from "./diagnostic-data.js";
import { readJSDocTagArguments } from "./jsdoc-tag-args.js";
import { reportRetiredForm } from "./retired-form.js";
import type { MacroContext } from "./types.js";

export interface RetiredDecorator {
  decorator: ts.Decorator;
  /** The macro's name, which a tag is written with whatever the import calls it. */
  name: string;
  /** The tag that does the same, `@derive(Eq)`; undefined when there is none. */
  tag?: string;
  /** What to do when there is no such tag. */
  help?: string;
}

/** What a file's transform (its context) has reported: a base class's field is read for each class. */
const reportedIn = new WeakMap<object, WeakSet<ts.Decorator>>();

/**
 * Report `decorators`, all on `node`. Those with a tag have one warning, at the
 * first, and one fix: a tag that a later fix added below the first comment
 * would be in a second one, and TypeScript reads only the last.
 */
export function reportRetiredDecorators(
  ctx: Pick<MacroContext, "sourceFile" | "diagnostic">,
  node: ts.Node,
  decorators: readonly RetiredDecorator[]
): void {
  let reported = reportedIn.get(ctx);
  if (!reported) reportedIn.set(ctx, (reported = new WeakSet()));
  if (decorators.length === 0 || reported.has(decorators[0].decorator)) return;
  reported.add(decorators[0].decorator);

  const tagged = decorators.filter((d) => d.tag !== undefined);
  const fix = tagged.length > 0 ? tagsFix(ctx.sourceFile, node, tagged) : undefined;
  for (const { decorator, name, tag, help } of decorators) {
    if (fix && tag !== undefined && decorator !== tagged[0].decorator) continue;
    reportRetiredForm(ctx, decorator, {
      form: `\`@${name}\` as a decorator`,
      instead: tag === undefined ? "write a JSDoc tag" : `write \`/** ${tag} */\``,
      help:
        tag === undefined
          ? help
          : `Put \`${tag}\` on a line of the JSDoc comment above the declaration.`,
      fix: tag === undefined ? undefined : fix,
    });
  }
}

/** Replaces `decorators` of `node` with their tags; undefined when a comment would be lost or move. */
function tagsFix(
  sf: ts.SourceFile,
  node: ts.Node,
  decorators: readonly RetiredDecorator[]
): DiagnosticFix | undefined {
  const { text, fileName: file } = sf;
  // It would apply to the line after the tag.
  if (/@ts-(ignore|expect-error)\b/.test(text.slice(node.getFullStart(), node.getStart(sf)))) {
    return undefined;
  }
  const edits: FixEdit[] = [];
  for (const { decorator } of decorators) {
    const end = decorator.end + /^\s*/.exec(text.slice(decorator.end))![0].length;
    if (/^\/[/*]/.test(text.slice(end, end + 2)) || hasCommentInside(sf, decorator)) {
      return undefined;
    }
    edits.push({ file, start: decorator.getStart(sf), end, newText: "" });
  }
  // Before a decorator that stays, too: after it, TypeScript attaches no JSDoc.
  const tags = decorators.map((d) => d.tag!);
  const added = jsDocTagEdit(sf, node, tags);
  if (!added) return undefined;
  return {
    id: "decorator-to-jsdoc",
    description: `Write ${tags.join(" ")} as a JSDoc tag`,
    preferred: true,
    safe: true,
    edits: joinTouchingEdits([added, ...edits]),
  };
}

/**
 * The tag that passes `args` to the macro `name`: `@cfgAttr("debug")`.
 * Undefined when one isn't a literal, or can't be written in a comment.
 */
export function literalArgumentsTag(
  sf: ts.SourceFile,
  name: string,
  args: readonly ts.Expression[]
): string | undefined {
  if (args.length === 0) return `@${name}`;
  const tag = `@${name}(${args.map((a) => printFixNode(a, sf).replace(/\s*\n\s*/g, " ")).join(", ")})`;
  // The reader of tags says what it understands.
  const probe = ts.createSourceFile("tag.ts", `/** ${tag} */\nlet x;`, sf.languageVersion, true);
  const read = ts.getJSDocTags(probe.statements[0])[0];
  if (read?.tagName.text !== name) return undefined;
  const { args: passed, problem, end } = readJSDocTagArguments(read);
  const isWhole = probe.text.slice(end) === " */\nlet x;";
  return !problem && isWhole && passed.length === args.length ? tag : undefined;
}
