/**
 * A name a file imports only for a JSDoc macro tag (`@derive(Clone)`) has no
 * reference in the AST: the tag is a comment. TypeScript elides such an
 * import, except under `verbatimModuleSyntax`, where the emitted JS kept
 * `import { Clone } from "typesugar"`, a runtime dependency on the macro
 * package that the decorator form never left. The import goes once the tag
 * has expanded.
 */
import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import * as path from "node:path";
import { macroTransformerFactory } from "../src/pipeline.js";
import { keepMacroReferencedImports } from "../src/keep-imports.js";

const OPTS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  skipLibCheck: true,
  verbatimModuleSyntax: true,
};

const SRC = `import { tailrec, Eq, Clone, Debug, Ord } from "typesugar";
import { Show, Option, Range, Ord as O, Semigroup } from "@typesugar/std";

/** @tailrec */
export function sum(n: number, acc: number): number {
  if (n === 0) return acc;
  return sum(n - 1, acc + n);
}

/** @derive(Eq, Clone) */
export interface Point {
  x: number;
}

/** @derive(Debug) */
export const notAType = 1;

/** @impl Show<Point> */
export const showPoint = { show: (p: Point) => String(p.x) };

/** @impl Show<Option<Point>> */
export const showMaybe = { show: (p: Point | null) => String(p?.x) };

/** @impl Show<Option<Point>[]> renders a list */
export const showList = { show: (ps: (Point | null)[]) => String(ps.length) };

/** @impl Show<[Range<number>, "O"] | { Semigroup: Point }> */
export const showPair = { show: (_: unknown) => "pair" };

export type PointEq = Eq<Point>;
`;

describe("an import used only by a JSDoc macro tag", () => {
  it("is not left in the JavaScript when verbatimModuleSyntax is on", () => {
    const file = path.resolve(__dirname, "__jsdoc_tag_imports__", "main.ts");
    const host = ts.createCompilerHost(OPTS);
    const read = host.readFile.bind(host);
    const get = host.getSourceFile.bind(host);
    host.readFile = (f) => (f === file ? SRC : read(f));
    host.fileExists = (f) => f === file || ts.sys.fileExists(f);
    host.getSourceFile = (f, lang, onError, create) =>
      f === file ? ts.createSourceFile(f, SRC, lang, true) : get(f, lang, onError, create);
    const program = ts.createProgram([file], OPTS, host);

    let js = "";
    program.emit(
      program.getSourceFile(file),
      (name, text) => {
        if (name.endsWith(".js")) js = text;
      },
      undefined,
      false,
      {
        before: [
          macroTransformerFactory(program, { cacheDir: false }),
          keepMacroReferencedImports(program),
        ],
      }
    );

    // The tags expanded.
    expect(js).toMatch(/while \(true\)/);
    expect(js).toMatch(/Point\.Clone = /);
    // `tailrec` and `Clone` are gone. The rest stay: `Eq` is still used as a
    // type, `Debug` names a derive that did not apply (a const has no
    // fields to derive from), and `Ord` is in no tag.
    const kept = /^import \{([^}]*)\} from "typesugar";$/m.exec(js)?.[1];
    expect(
      kept
        ?.split(",")
        .map((s) => s.trim())
        .sort()
    ).toEqual(["Debug", "Eq", "Ord"]);
    // Every name the `@impl` types spell is gone too. `Semigroup` is there
    // only a property and `O` a string, so no tag used those imports.
    expect(js).toMatch(/^import \{ Ord as O, Semigroup \} from "@typesugar\/std";$/m);
  }, 30_000);
});
