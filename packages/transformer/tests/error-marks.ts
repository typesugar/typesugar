/**
 * The errors that a test's program should have, marked in its text: `/*!TS2345*\/` stands right
 * before the place of the error. Several in a row are all at the place after the last.
 *
 * `/*!TS2345@source*\/` is an error of the default check only, and `/*!TS2345@expanded*\/` one of
 * `--check=expanded` only. What follows the code after a space, `/*!TS2345 its note*\/`, is for the test.
 */

export type Model = "source" | "expanded";

/** A place as the CLI gives it: line and column count from 1. */
export interface ErrorPlace {
  code: number;
  line?: number;
  column?: number;
}

const MARK = String.raw`\/\*!TS(\d+)(?:@(source|expanded))?(?: ([^*]+))?\*\/`;
const REST_OF_ROW = new RegExp(`^(?:${MARK})*`);

export interface Mark extends Required<ErrorPlace> {
  note?: string;
}

/** The errors that `text` has marks for, as `model` should report them. */
export function marksIn(text: string, model: Model = "source"): Mark[] {
  return [...text.matchAll(new RegExp(MARK, "g"))]
    .filter(([, , only]) => only === undefined || only === model)
    .map(({ index, 0: mark, 1: code, 3: note }) => {
      const end = index + mark.length;
      const before = text.slice(0, end + REST_OF_ROW.exec(text.slice(end))![0].length).split("\n");
      return { code: Number(code), line: before.length, column: before.at(-1)!.length + 1, note };
    });
}

/** `TS<code>@<line>:<column>` of each, sorted. */
export const asText = (errors: readonly ErrorPlace[]): string[] =>
  errors.map(({ code, line, column }) => `TS${code}@${line}:${column}`).sort();
