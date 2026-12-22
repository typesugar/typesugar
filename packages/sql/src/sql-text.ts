/**
 * Reading SQL text just well enough to tell code from literals and comments.
 *
 * Standard SQL quoting plus Postgres dollar quotes; MySQL's backslash escapes are
 * not read. So nothing here may be used to decide whether text is safe.
 *
 * @module
 */

/** String and quoted-name literals, comments, and dollar-quoted strings. */
const NOT_CODE =
  /'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|--[^\n]*|\/\*[\s\S]*?\*\/|\$([A-Za-z_]\w*)?\$[\s\S]*?\$\1\$/g;

/** What {@link scanSql} finds. */
export interface ScannedSql {
  /** The text with every literal and comment replaced by a space. */
  readonly code: string;
  readonly hasLineComment: boolean;
  /** The text ends inside a `--` comment, which would swallow whatever follows. */
  readonly endsInLineComment: boolean;
}

export function scanSql(text: string): ScannedSql {
  let hasLineComment = false;
  let endsInLineComment = false;
  const code = text.replace(NOT_CODE, (match: string, _tag: string | undefined, at: number) => {
    if (match.startsWith("--")) {
      hasLineComment = true;
      endsInLineComment = at + match.length === text.length;
    }
    return " ";
  });
  return { code, hasLineComment, endsInLineComment };
}

/** Whether a statement has a RETURNING clause (not just the word in a string or comment). */
export function hasReturning(text: string): boolean {
  return /\bRETURNING\b/i.test(scanSql(text).code);
}

/** Whether a complete statement gives rows: a SELECT, a WITH ending in one, or a RETURNING. */
export function returnsRows(text: string): boolean {
  const { code } = scanSql(text);
  if (/^\s*SELECT\b/i.test(code) || /\bRETURNING\b/i.test(code)) return true;
  if (!/^\s*WITH\b/i.test(code)) return false;
  // The statement a WITH introduces is the first one outside parentheses.
  let depth = 0;
  let topLevel = "";
  for (const char of code) {
    if (char === "(") depth++;
    else if (char === ")") depth--;
    else if (depth === 0) topLevel += char;
  }
  const main = /\b(SELECT|VALUES|TABLE|INSERT|UPDATE|DELETE|MERGE)\b/i.exec(topLevel);
  return !!main && /^(SELECT|VALUES|TABLE)$/i.test(main[1]);
}
