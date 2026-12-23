import * as ts from "typescript";

/**
 * One literal piece of a template (`` `...` ``, `` `...${ ``, `}...${` or
 * `` }...` ``) as the text the program would see at runtime, with the way back
 * from an offset in that text to the source.
 */
export class TemplateText {
  readonly text: string;
  private readonly contentStart: number;
  /** Source offset of each character of `text`, when they don't line up one to one. */
  private readonly offsets: readonly number[] | undefined;

  constructor(
    readonly literal: ts.TemplateLiteralLikeNode,
    sourceFile: ts.SourceFile
  ) {
    this.text = literal.text;
    this.contentStart = literal.getStart(sourceFile) + 1;
    const closing =
      ts.isTemplateHead(literal) || ts.isTemplateMiddle(literal) ? "${".length : "`".length;
    const written = sourceFile.text.slice(this.contentStart, literal.end - closing);
    this.offsets = written === this.text ? undefined : cookedOffsets(written);
  }

  /** The source position of the character at `offset` in `text`. */
  sourcePosition(offset: number): number {
    return this.contentStart + (this.offsets?.[offset] ?? offset);
  }
}

/**
 * For each UTF-16 unit of the cooked text, the offset in the written text of
 * the escape or character it came from, plus one entry for the end. Escapes and
 * CRLF line endings are where the two differ.
 */
function cookedOffsets(written: string): number[] {
  const offsets: number[] = [];
  const token = /\\(?:u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|\r\n|[^])|\r\n|[^]/g;
  for (const match of written.matchAll(token)) {
    const raw = match[0];
    const isLineContinuation = /^\\[\r\n\u2028\u2029]/.test(raw);
    const isAstral = raw.startsWith("\\u{") && parseInt(raw.slice(3), 16) > 0xffff;
    const units = isLineContinuation ? 0 : isAstral ? 2 : 1;
    for (let i = 0; i < units; i++) offsets.push(match.index);
  }
  offsets.push(written.length);
  return offsets;
}
