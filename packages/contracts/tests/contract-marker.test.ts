/**
 * The marker `@contract` is retired (TS9232): the fix deletes it, and leaves a
 * file whose blocks are the same contracts.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { transformCode } from "@typesugar/transformer";
import "../src/macros.js";

const SYNTAX = `import "@typesugar/contracts/syntax";\n`;
const MARKER = `import { contract } from "@typesugar/contracts";\n`;
const MESSAGE =
  "`@contract` is a retired form: delete it, the `requires:` and `ensures:` blocks are enough";

let files = 0;
/** In this package by default, so that imports resolve from it. */
function transform(code: string, directory = new URL(".", import.meta.url).pathname) {
  const fileName = `${directory}marker-${files++}.virtual.ts`;
  const { code: expanded, diagnostics } = transformCode(code, { fileName });
  return {
    code: expanded
      .replace(/^import .*$|\/\/.*$/gm, "")
      .replace(/\/\*.*?\*\//gs, "")
      .replace(/\s+/g, " ")
      .trim(),
    retired: diagnostics.filter((d) => d.code === 9232).map((d) => d.data!),
    others: diagnostics.filter((d) => d.code !== 9232).map((d) => d.message),
  };
}

function apply(code: string, edits: readonly { start: number; end: number; newText: string }[]) {
  const last = [...edits].sort((a, b) => b.start - a.start);
  // `typesugar fix` skips a fix with an insertion next to another of its edits.
  for (const [i, e] of last.slice(1).entries()) {
    const isInsertion = e.start === e.end || last[i].start === last[i].end;
    expect(e.end).toBeLessThan(last[i].start + (isInsertion ? 0 : 1));
  }
  return last.reduce((text, e) => text.slice(0, e.start) + e.newText + text.slice(e.end), code);
}

/** `code` has one warning, whose fix gives `expected`: the same contracts, and no warning. */
function check(code: string, expected: string, safe = true) {
  const before = transform(code);
  expect(before.retired.map((d) => d.message)).toEqual([MESSAGE]);
  const [fix] = before.retired[0].fixes;
  expect(apply(code, fix.edits)).toBe(expected);
  expect(fix.safe).toBe(safe);
  const after = transform(expected);
  expect(after.retired).toEqual([]);
  if (safe) expect(after.others).toEqual(before.others);
  return { before, after, help: before.retired[0].help };
}
const same = ({ before, after }: ReturnType<typeof check>) => {
  expect(before.code).toContain("Precondition failed");
  expect(after.code).toBe(before.code);
};

const half = (n = "") =>
  `export function half${n}(x: number): number {\n  requires: { x > 0; }\n  return x / 2;\n}\n`;

describe("the marker @contract", () => {
  it("goes as a decorator, and the syntax module takes the place of its import", () => {
    same(
      check(
        `${MARKER}\n@contract\n${half()}@contract export class A {}\n`.replace(
          "@contract export class A {}\n",
          `export class A {\n  @contract\n  ${half("er").replace("export function ", "")}}\n`
        ),
        `${SYNTAX}\n${half()}export class A {\n  ${half("er").replace("export function ", "")}}\n`
      )
    );
  });

  it("goes as a tag, with a comment that says nothing else", () => {
    same(
      check(
        `${SYNTAX}/** @contract */\n${half()}\n/**\n * Halves.\n * @contract\n * @pure\n */\n${half("2")}`,
        `${SYNTAX}${half()}\n/**\n * Halves.\n * @pure\n */\n${half("2")}`
      )
    );
  });

  it("goes with an import that names more, and from a file that has the labels", () => {
    same(
      check(
        `${SYNTAX}import { contract as c, old } from "@typesugar/contracts";\nexport const o = old;\n@c\n${half()}`,
        `${SYNTAX}import { old } from "@typesugar/contracts";\nexport const o = old;\n${half()}`
      )
    );
  });

  it("leaves the other names of its import when the file needs the labels", () => {
    const rest = `export const o = old;\n`;
    same(
      check(
        `import { contract, old } from "@typesugar/contracts";\n${rest}@contract\n${half()}`,
        `import { old } from "@typesugar/contracts";\n${SYNTAX}${rest}${half()}`
      )
    );
  });

  it("goes alone where the file imports the labels that it uses, by name", () => {
    const named = `import { requires } from "@typesugar/contracts/syntax";\n`;
    same(check(`${named}/** @contract */\n${half()}`, `${named}${half()}`));
  });

  it("goes for sure where the file's other labels are no contract blocks", () => {
    const loop = `export function g(): void {\n  outer: for (;;) break outer;\n}\n`;
    same(check(`${MARKER}@contract\n${half()}${loop}`, `${SYNTAX}${half()}${loop}`));
  });

  it("leaves what another module calls contract, or invariant", () => {
    // Outside this package: a module in it would be the package's own.
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "contract-marker-"));
    try {
      const deal = path.join(directory, "deal");
      const functions = `export const contract = (..._: unknown[]): void => {};\nexport const invariant = (_f: unknown) => contract;\n`;
      fs.writeFileSync(`${deal}.ts`, functions);
      const own = `import { contract as deal, invariant } from ${JSON.stringify(deal)};\n`;
      const rest = `@invariant((a: A) => a.x > 0)\nexport class A {\n  x = 1;\n  @deal\n  m() {}\n}\n`;
      check(`${SYNTAX}${own}/** @contract */\n${half()}${rest}`, `${SYNTAX}${own}${half()}${rest}`);
      expect(transform(`${SYNTAX}${own}${rest}`).code).toMatch(/^@invariant\(.*@deal/);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("is only offered to go where the import would make contracts of other blocks", () => {
    const { after, before, help } = check(
      `/** @contract */\n${half()}${half("2")}`,
      `${SYNTAX}\n${half()}${half("2")}`,
      false
    );
    expect(help).toMatch(/also makes contracts of the blocks/);
    expect([before, after].map((r) => r.code.match(/Precondition failed/g)?.length)).toEqual([
      1, 2,
    ]);
  });

  it.each([
    [
      "a renamed block's neighbour",
      `import { requires as pre } from "@typesugar/contracts/syntax";\n`,
      `export function g(x: number): number {\n  pre: { x > 0; }\n  ensures: { x > 5; }\n  return x;\n}\n`,
    ],
    [
      "one in an arrow function",
      "",
      `export const g = (x: number): number => {\n  requires: { x > 0; }\n  return x;\n};\n`,
    ],
    [
      "one that a marked function has beside its own",
      `import { requires as pre } from "@typesugar/contracts/syntax";\n`,
      `/** @contract */\nexport function g(x: number): number {\n  pre: { x > 0; }\n  ensures: { x > 5; }\n  return x;\n}\n`,
    ],
  ])("is only offered to go where the import would make a contract of %s", (_, imports, g) => {
    const [warning] = transform(`${imports}/** @contract */\n${half()}${g}`).retired;
    expect(warning.fixes.map((f) => f.safe)).toEqual([false]);
  });

  it("goes from each import", () => {
    same(
      check(
        `${MARKER}import { contract as c } from "@typesugar/contracts";\n@contract\n${half()}@c\n${half("2")}`,
        `${SYNTAX}${half()}${half("2")}`
      )
    );
  });

  it("goes from an import that names it twice", () => {
    const marked = `@contract\n${half()}@c\n${half("2")}`;
    const twice = `import { contract, contract as c } from "@typesugar/contracts";\n`;
    same(check(twice + marked, `${SYNTAX}${half()}${half("2")}`));
    same(check(SYNTAX + twice + marked, `${SYNTAX}${half()}${half("2")}`));
    same(
      check(
        twice.replace(" }", ", old }") + marked,
        `import { old } from "@typesugar/contracts";\n${SYNTAX}${half()}${half("2")}`
      )
    );
  });

  it("leaves an import that has a comment, or that the file also uses elsewhere", () => {
    const commented = MARKER.replace("contract", "/* for tests */ contract");
    same(check(`${commented}@contract\n${half()}`, `${commented}${SYNTAX}${half()}`));
    const use = "export const own = contract;\n";
    same(check(`${MARKER}${use}@contract\n${half()}`, `${MARKER}${SYNTAX}${use}${half()}`));
  });

  it("leaves a module when the last import goes", () => {
    const one = MARKER.replace("contract", "contract as c");
    const code = "function one(): number {\n  return 1;\n}\none();\n";
    check(`${MARKER}${one}@contract\n@c\n${code}`, `export {};\n${code}`);
  });

  it("goes from a method, where a tag did nothing", () => {
    const method = `${half("er").replace("export function ", "")}}\n`;
    const [before, after] = [
      `/** @contract */\n${half()}export class A {\n  /** @contract */\n  ${method}`,
      `${half()}export class A {\n  ${method}`,
    ];
    same(check(SYNTAX + before, SYNTAX + after));
    // With the import that the function needs, the method has a contract as well.
    check(before, `${SYNTAX}\n${after}`, false);
  });

  it("is not what the blocks alone are, or another package's decorator", () => {
    expect(transform(`${SYNTAX}${half()}`).retired).toEqual([]);
    const own = `const contract = (f: unknown, _c?: unknown): void => void f;\nexport class A {\n  @contract\n  m() {}\n}\n`;
    expect(transform(own, "/virtual/").retired).toEqual([]);
  });
});
