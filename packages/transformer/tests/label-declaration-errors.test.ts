/**
 * An error in the declaration that a labeled block is the value of
 * (`const b: string = seq: {…}`), or in `if (…) return seq: {…}`, is where the user wrote
 * what is wrong, however many lines the block has.
 */

import { beforeAll, describe, expect, it } from "vitest";
import * as path from "node:path";
import { createPipeline } from "../src/index.js";
import { CLI_TIMEOUT, cliProjects, found, hasBuild, type CliProject } from "./cli-project.js";

const project = cliProjects();

const HEADER = `import "typesugar/required";\nimport "@typesugar/std/syntax/do";\n`;
const BLOCK = `seq: {\n  a << [1];\n} yield: { a }`;
const NEXT = `export const next = 1;`;

const withHeader = (texts: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(texts).map(([file, text]) => [file, `${HEADER}${text}\n`]));

// By file: `/*TS2322*/` stands before the start of each error, with `@expanded` when only the
// expanded check finds it.
const FILES = withHeader({
  "declared.ts": `export const /*TS2322@expanded*/b: string = ${BLOCK};\n${NEXT}`,
  "no-semicolon.ts": `export const /*TS2322@expanded*/b: string = ${BLOCK}\n${NEXT}`,
  "second.ts": `export const a = 1, /*TS2322@expanded*/b: string = ${BLOCK}, d = 2;\n${NEXT}`,
  "both.ts": `export const /*TS2322@expanded*/a: string = ${BLOCK},\n  /*TS2322@expanded*/b: number = ${BLOCK};\n${NEXT}`,
  "pattern.ts": `export const { /*TS2339@expanded*/nope } = ${BLOCK};\n${NEXT}`,
  "returned-if.ts": `export function f(q: boolean): string {\n  if (q) /*TS2322@expanded*/return ${BLOCK};\n  return "";\n}`,
  // What the source check finds in the text around the block.
  "annotation.ts": `export const b: /*TS2304*/Missing = ${BLOCK};\n${NEXT}`,
  "annotation-second.ts": `export const a = 1, b: /*TS2304*/Missing = ${BLOCK};\n${NEXT}`,
  "default-value.ts": `export const { length = /*TS2304*/missing } = ${BLOCK};\n${NEXT}`,
  "after.ts": `export const b = ${BLOCK}, c: string = 1 as /*TS2304*/Missing;\n${NEXT}`,
  "directive-within.ts": `export const /*TS2322@expanded*/b: string =\n  // @ts-ignore: the block\n  ${BLOCK};\n${NEXT}`,
});

// A directive accepts such an error. The source check doesn't find the error, and says "unused".
const ACCEPTED = withHeader({
  "accepted.ts": `// @ts-expect-error: on purpose\nexport const b: string = ${BLOCK};\n${NEXT}`,
  "accepted-return.ts": `export function f(q: boolean): string {\n  // @ts-expect-error: on purpose\n  if (q) return ${BLOCK};\n  return "";\n}`,
});

/** `file(line,column) code` of each error that is marked. */
const marked = (expanded: boolean): string[] =>
  Object.entries(FILES)
    .flatMap(([file, text]) =>
      [...text.matchAll(/\/\*(TS\d+)(@expanded)?\*\//g)]
        .filter((mark) => expanded || !mark[2])
        .map((mark) => {
          const lines = text.slice(0, mark.index + mark[0].length).split("\n");
          return `${file}(${lines.length},${lines.at(-1)!.length + 1}) ${mark[1]}`;
        })
    )
    .sort();

describe
  .runIf(hasBuild)
  .concurrent("the declaration of a labeled block's value", { timeout: CLI_TIMEOUT }, () => {
    let source: CliProject;
    let expanded: CliProject;
    beforeAll(() => {
      source = project("source", FILES);
      expanded = project("expanded", { ...FILES, ...ACCEPTED });
    });

    it.each(["check", "build"])("%s", async (command) => {
      const { output } = await source.cli(command);
      expect(found(output)).toEqual(marked(false));
    });

    it("check --strict", async () => {
      const { output } = await expanded.cli("check", "--strict");
      expect(found(output)).toEqual(marked(true));
    });
  });

it("the bundler plugins' strict check", () => {
  const { dir } = project("plugins", { ...FILES, ...ACCEPTED });
  const errors = createPipeline(path.join(dir, "tsconfig.json"), {
    strict: true,
  }).strictTypecheck();
  expect(
    errors
      .map(({ file, start, code }) => {
        const { line, character } = file!.getLineAndCharacterOfPosition(start!);
        return `${path.basename(file!.fileName)}(${line + 1},${character + 1}) TS${code}`;
      })
      .sort()
  ).toEqual(marked(true));
});
