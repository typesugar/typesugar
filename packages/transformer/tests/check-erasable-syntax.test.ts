/**
 * `typesugar check` under `erasableSyntaxOnly`: the option is about the source as
 * written. `@derive` and `@impl` generate namespaces, which it rejects (TS1294).
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");

const MAIN = `import "typesugar/required";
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
`;

describe.skipIf(!fs.existsSync(cliPath))("check under erasableSyntaxOnly", () => {
  let dir: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-erasable-"));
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
        files: ["main.ts"],
      })
    );
    fs.writeFileSync(path.join(dir, "main.ts"), MAIN);
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const expected = MAIN.split("\n").flatMap((line, i) =>
    line.includes("// not erasable") ? [`TS1294@${i + 1}`] : []
  );

  it.each([[[]], [["--strict"]], [["--check=expanded"]]])(
    "check %j reports only what the user wrote",
    (flags) => {
      const { stdout, stderr } = spawnSync(process.execPath, [cliPath, "check", ...flags], {
        cwd: dir,
        encoding: "utf-8",
        timeout: 60_000,
      });
      const errors = [...(stdout + stderr).matchAll(/main\.ts\((\d+),\d+\): error (TS\d+)/g)];
      expect(errors.map((m) => `${m[2]}@${m[1]}`)).toEqual(expected);
    }
  );
});
