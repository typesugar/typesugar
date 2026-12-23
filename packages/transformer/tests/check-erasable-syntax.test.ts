/**
 * `erasableSyntaxOnly` is about the source as written, not about the namespaces that
 * `@derive` and `@impl` generate (TS1294): in the CLI, a bundler plugin and the editor.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as ts from "typescript";
import { fileURLToPath } from "node:url";
import { createPipeline } from "../src/pipeline.js";
import { TsServer, hasPluginBuild, writePluginProbe } from "./tsserver-harness.js";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");

/** An error is due at each line with `// not erasable`, and nowhere else. */
const FILES: Record<string, string> = {
  "instances.ts": `import "typesugar/required";
import { Eq } from "typesugar";

/** @typeclass */
export interface Show<A> {
  show(a: A): string;
}
/** @derive(Eq) */
export interface User {
  name: string;
}
/** @impl Show<User> */
export const showUser: Show<User> = { show: (u) => u.name };

export namespace Types {
  /** @derive(Eq) */
  export interface Point {
    x: number;
  }
}

/** @derive(Eq) */
export class Pixel {
  constructor(public x: number) {} // not erasable
}
export enum Colour { // not erasable
  Red,
}
export namespace Util { // not erasable
  export const one = 1;
}
`,
  // The macro's own `i` is one that the user has too, further down.
  "names.ts": `import "typesugar/required";
import { validate } from "@typesugar/validate";
export const check = validate<{ ids: string[] }>();
export enum Size { // not erasable
  Big,
}
for (let i = 0; i < 3; i++) console.log(i);
`,
  "casts.ts": `import "typesugar/required";
import { comptime } from "typesugar";
export const three = comptime(() => 1 + 2);
export function text(x: unknown): string {
  return <any>x; // not erasable
}
export function accepted(x: unknown): string {
  // @ts-expect-error our build erases it
  return <any>x;
}
`,
  // Two rewrites before the program is parsed: `F<A>`, and a label in an expression.
  "rewritten.ts": `import "typesugar/required";
export interface Functor<F> {
  map<A, B>(fa: F<A>, f: (a: A) => B): F<B>;
}
export enum Shape { // not erasable
  Round,
}
`,
  "label.ts": `import "typesugar/required";
import "@typesugar/std/syntax/do";
export const sums = let: {
  a << [1, 2];
}
yield: <number>a + 1; // not erasable
export enum After { // not erasable
  One,
}
`,
  "both.ts": `import "typesugar/required";
import "@typesugar/std/syntax/do";
export interface Functor<F> {
  map<A, B>(fa: F<A>, f: (a: A) => B): F<B>;
}
export const sums = let: { a << [1, 2] } yield: { a + 1 };
export class Box {
  constructor(private readonly value: number) {} // not erasable
}
`,
  // As written, TypeScript reads the rest of this file as a part of the template.
  "template.ts": `import "typesugar/required";
import "@typesugar/std/syntax/do";
export const label = \`total \${let: { a << [1, 2] } yield: { a + 1 }} items\`;
export enum Last { // not erasable
  One,
}
`,
};

describe.skipIf(!fs.existsSync(cliPath))("erasableSyntaxOnly", () => {
  let dir: string;

  beforeAll(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-erasable-")));
    fs.symlinkSync(path.resolve(pkgRoot, "../../node_modules"), path.join(dir, "node_modules"));
    fs.writeFileSync(path.join(dir, "package.json"), `{"type":"module","private":true}`);
    fs.writeFileSync(
      path.join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          strict: true,
          types: [],
          skipLibCheck: true,
          erasableSyntaxOnly: true,
          noEmit: true,
        },
        files: Object.keys(FILES),
      })
    );
    for (const [name, text] of Object.entries(FILES)) fs.writeFileSync(path.join(dir, name), text);
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const expectedIn = (name: string, text: string, linesTooLow = 0): string[] =>
    text
      .split("\n")
      .flatMap((line, i) =>
        line.includes("// not erasable") ? [`TS1294 ${name}:${i + 1 + linesTooLow}`] : []
      );
  const expected = Object.entries(FILES)
    .flatMap(([name, text]) => expectedIn(name, text))
    .sort();
  const placesOf = (errors: readonly ts.Diagnostic[]) =>
    errors
      .map((d) => {
        const line = d.file!.getLineAndCharacterOfPosition(d.start!).line + 1;
        return `TS${d.code} ${path.basename(d.file!.fileName)}:${line}`;
      })
      .sort();

  it.each([[[]], [["--strict"]], [["--check=expanded"]]])("check %j", (flags) => {
    const { stdout, stderr } = spawnSync(process.execPath, [cliPath, "check", ...flags], {
      cwd: dir,
      encoding: "utf-8",
      timeout: 60_000,
    });
    const errors = [...(stdout + stderr).matchAll(/(\w+\.ts)\((\d+),\d+\): error (TS\d+)/g)];
    // The source check places every error in a file with `F<A>` one line too low.
    const isTooLow = (name: string) => flags.length === 0 && FILES[name].includes("F<A>");
    expect(errors.map((m) => `${m[3]} ${m[1]}:${m[2]}`).sort()).toEqual(
      Object.entries(FILES)
        .flatMap(([name, text]) => expectedIn(name, text, isTooLow(name) ? 1 : 0))
        .sort()
    );
  });

  it.each([true, "incremental"] as const)("a bundler plugin's `strict: %j`", (strict) => {
    const errors = createPipeline(path.join(dir, "tsconfig.json"), { strict }).strictTypecheck();
    expect(placesOf(errors)).toEqual(expected);
  });

  it('`strict: "incremental"` after an edit that expands to the same code', () => {
    const file = path.join(dir, "casts.ts");
    let text = FILES["casts.ts"];
    const pipeline = createPipeline(path.join(dir, "tsconfig.json"), {
      strict: "incremental",
      readFile: (name) => (path.normalize(name) === file ? text : ts.sys.readFile(name)),
    });
    const inCasts = () => placesOf(pipeline.strictTypecheck()).filter((p) => /casts/.test(p));
    expect(inCasts()).toEqual(expectedIn("casts.ts", text));
    for (const edited of [
      // The macro discards the cast, and the comment; the new lines move the error further down.
      text.replace("comptime(() => 1 + 2);", "comptime(() =>\n  <number>1 + 2 // not erasable\n);"),
      text,
    ]) {
      text = edited;
      pipeline.invalidate(file);
      expect(inCasts()).toEqual(expectedIn("casts.ts", text));
    }
  });

  it("a `@ts-expect-error` after a label in a template accepts one", () => {
    const enums = FILES["template.ts"] + "// @ts-expect-error\nexport enum Accepted {}\n";
    fs.writeFileSync(path.join(dir, "accepted.ts"), enums);
    const config = path.join(dir, "tsconfig.accepted.json");
    fs.writeFileSync(config, `{ "extends": "./tsconfig.json", "files": ["accepted.ts"] }`);
    const errors = createPipeline(config, { strict: true }).strictTypecheck();
    expect(placesOf(errors)).toEqual(expectedIn("accepted.ts", enums));
  });

  it("the disk cache keeps them", () => {
    const cached = ["instances.ts", "casts.ts", "rewritten.ts"];
    const config = path.join(dir, "tsconfig.cached.json");
    fs.writeFileSync(config, JSON.stringify({ extends: "./tsconfig.json", files: cached }));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const strictCheck = () => {
      log.mockClear();
      const diskCache = path.join(dir, "cache");
      const pipeline = createPipeline(config, { strict: true, verbose: true, diskCache });
      const places = placesOf(pipeline.strictTypecheck());
      pipeline.cleanup();
      return { places, hits: log.mock.calls.filter(([m]) => /Disk cache hit/.test(m)).length };
    };
    const places = cached.flatMap((name) => expectedIn(name, FILES[name])).sort();
    expect(strictCheck()).toEqual({ places, hits: 0 });
    expect(strictCheck()).toEqual({ places, hits: cached.length });
    log.mockRestore();
  });

  it.skipIf(!hasPluginBuild)("the editor", async () => {
    const server = new TsServer(dir, writePluginProbe(dir));
    const places: string[] = [];
    try {
      for (const name of Object.keys(FILES)) {
        const file = path.join(dir, name);
        server.open(file);
        for (const d of await server.semanticDiagnostics(file)) {
          if (d.category === "error") places.push(`TS${d.code} ${name}:${d.start.line}`);
        }
      }
    } finally {
      await server.exit();
    }
    expect(places.sort()).toEqual(expected);
  });
});
