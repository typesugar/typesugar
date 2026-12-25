/**
 * A file where a `match` arm binds names is checked in the expansion too, but
 * only for what is made from those names. The expansion types other code its own
 * way: `assert` stores each part of its argument in an `any[]`, which loses the
 * narrowing in `route !== null && route.weight`. That is not the user's error.
 * (What must be reported is in the check corpus, `match-stored-values.ts`.)
 */
import { afterAll, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

const cliPath = path.resolve(__dirname, "../dist/cli.js");

describe.skipIf(!fs.existsSync(cliPath))("an error about code that had its type as written", () => {
  const dir = fs.mkdtempSync(path.join(__dirname, "../.tmp-untyped-as-written-"));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const check = (main: string) => {
    fs.writeFileSync(path.join(dir, "main.ts"), main);
    const compilerOptions = {
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "Bundler",
      strict: true,
      skipLibCheck: true,
      types: [],
    };
    fs.writeFileSync(
      path.join(dir, "tsconfig.json"),
      JSON.stringify({ compilerOptions, include: ["main.ts"] })
    );
    const r = spawnSync(process.execPath, [cliPath, "check"], {
      cwd: dir,
      encoding: "utf-8",
      timeout: 60_000,
    });
    return `${r.stdout}${r.stderr}`.split("\n").filter((l) => l.includes(": error "));
  };

  const HEAD = `import "typesugar/required";
import { match } from "@typesugar/std";
import { assert } from "@typesugar/testing";
type Block = { kind: "table"; rows: string[][] } | { kind: "link"; url: string };
declare const route: { weight: number } | null;
`;

  it("is not reported beside a match, whether or not its holder has a type", () => {
    expect(
      check(`${HEAD}
assert(route !== null && route.weight === 8);
export const typed = (b: Block): string =>
  match(b).case({ kind: "link", url }).then(url).else("");
export function stored(b: Block): string {
  const link = match(b).case({ kind: "link", url }).then(url).else("");
  assert(route !== null && route.weight === 8 && link !== "");
  return link;
}
export function nullable(b: Block): void {
  const link = match(b).case({ kind: "link", url }).then(url).else(null);
  assert(link !== null && link.length > 0);
}
`)
    ).toEqual([]);
  });
});
