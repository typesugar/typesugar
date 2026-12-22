/**
 * Reading SQL text just well enough to tell code from literals and comments.
 *
 * Standard SQL quoting plus Postgres dollar quotes and `E'…'` strings. The text comes
 * without its dialect, so some MySQL text is misread: a backslash escape in a plain
 * string, quotes and parentheses after a `#`, and a block comment that
 * contains another opening. So nothing here may be used to decide whether text is safe.
 *
 * @module
 */

/** What {@link scanSql} finds. */
export interface ScannedSql {
  /** The text with every literal and comment replaced by a space; an unclosed one stays. */
  readonly code: string;
  readonly hasLineComment: boolean;
  /**
   * The text ends inside a line comment, which would swallow whatever follows.
   * MySQL's `#` counts here too: where it is an operator, a newline after it does no harm.
   */
  readonly endsInLineComment: boolean;
}

const SPECIAL = /['"`#\n$]|--|\/\*/g;
/** The quoted part of a Postgres `E'…'` string. */
const ESCAPE_STRING = /'[^'\\]*(?:(?:\\[^]|'')[^'\\]*)*'/y;
const DOLLAR_TAG = /\$(?:[A-Za-z_]\w*)?\$/y;

export function scanSql(text: string): ScannedSql {
  const commentEnd = blockCommentReader(text);
  let code = "";
  let hasLineComment = false;
  let afterHash = false;
  let i = 0;
  for (;;) {
    SPECIAL.lastIndex = i;
    const m = SPECIAL.exec(text);
    if (!m) break;
    const at = m.index;
    let end = -1;
    switch (m[0]) {
      case "\n":
        afterHash = false;
        break;
      case "#":
        afterHash = true;
        break;
      case "--":
        hasLineComment = true;
        end = text.indexOf("\n", at);
        if (end < 0) {
          return { code: code + text.slice(i, at) + " ", hasLineComment, endsInLineComment: true };
        }
        break;
      case "/*":
        end = commentEnd(at);
        break;
      case "$":
        end = dollarQuoteEnd(text, at);
        break;
      default:
        end = quoteEnd(text, at);
    }
    if (end < 0) {
      code += text.slice(i, at + m[0].length);
      i = at + m[0].length;
    } else {
      code += text.slice(i, at) + " ";
      i = end;
    }
  }
  return { code: code + text.slice(i), hasLineComment, endsInLineComment: afterHash };
}

/** The end of the literal or quoted name that opens at `at` (a doubled quote is part of it), or -1. */
function quoteEnd(text: string, at: number): number {
  const quote = text[at];
  if (quote === "'" && /(?:^|\W)e$/i.test(text.slice(Math.max(0, at - 2), at))) {
    ESCAPE_STRING.lastIndex = at;
    return ESCAPE_STRING.test(text) ? ESCAPE_STRING.lastIndex : -1;
  }
  let end = text.indexOf(quote, at + 1);
  while (end >= 0 && text[end + 1] === quote) end = text.indexOf(quote, end + 2);
  return end < 0 ? -1 : end + 1;
}

function dollarQuoteEnd(text: string, at: number): number {
  if (/\w/.test(text.charAt(at - 1))) return -1; // a$b$c is a name
  DOLLAR_TAG.lastIndex = at;
  const tag = DOLLAR_TAG.exec(text)?.[0];
  if (!tag) return -1;
  const close = text.indexOf(tag, at + tag.length);
  return close < 0 ? -1 : close + tag.length;
}

/**
 * Finds where the block comment that opens at an offset ends, or -1. Comments nest
 * in Postgres only, so when nesting leaves one open the first close ends it.
 */
function blockCommentReader(text: string): (at: number) => number {
  let nests = true;
  let anyClose = true;
  return (at) => {
    if (!anyClose) return -1;
    const first = text.indexOf("*/", at + 2);
    if (first < 0) {
      anyClose = false;
      return -1;
    }
    if (nests) {
      const mark = /\/\*|\*\//g;
      mark.lastIndex = at + 2;
      let depth = 1;
      for (let m = mark.exec(text); m; m = mark.exec(text)) {
        depth += m[0] === "/*" ? 1 : -1;
        if (depth === 0) return mark.lastIndex;
      }
      nests = false;
    }
    return first + 2;
  };
}

/** `code` without anything in parentheses: a subquery's or a CTE's words are not the statement's. */
function outsideParens(code: string): string {
  let depth = 0;
  return code.replace(/[()]|[^()]+/g, (part) => {
    if (part === "(") depth++;
    else if (part === ")") depth--;
    else if (depth === 0) return part;
    return " ";
  });
}

/** Whether a statement has a RETURNING clause of its own (not one in a CTE, a string or a comment). */
export function hasReturning(text: string): boolean {
  return /\bRETURNING\b/i.test(outsideParens(scanSql(text).code));
}

/**
 * Whether a complete statement gives rows: a SELECT, a WITH ending in one, or a
 * RETURNING. A bare VALUES counts as the clause of an INSERT, not a statement.
 */
export function returnsRows(text: string): boolean {
  const own = outsideParens(scanSql(text).code);
  if (/^\s*SELECT\b/i.test(own) || /\bRETURNING\b/i.test(own)) return true;
  if (!/^\s*WITH\b/i.test(own)) return false;
  const main = /\b(SELECT|VALUES|TABLE|INSERT|UPDATE|DELETE|MERGE)\b/i.exec(own);
  return !!main && /^(SELECT|VALUES|TABLE)$/i.test(main[1]);
}
