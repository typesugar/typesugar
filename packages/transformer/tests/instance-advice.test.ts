/**
 * TS9053 and TS9054 give a line only if following it does what it says (`advice.ts`).
 * So each line here is followed: the message has to be gone then, and the code to
 * compile and to run.
 */
import { describe, expect, it } from "vitest";
import * as std from "@typesugar/std";
import { run, transformAll, typecheck, type Files } from "./external-types-harness.js";

interface Said {
  readonly message: string;
  /** What it is about: the source at its place, `a === b`. */
  readonly text: string;
  readonly line: number;
}

const only = ["main.ts"];

function saidOf(files: Files): Said[] {
  return transformAll(files, only).located["main.ts"].filter(
    ({ message, severity }) => severity === "error" || /TS905[34]/.test(message)
  );
}

const helpsOf = ({ message }: Said): string[] =>
  [...message.matchAll(/= help: (To (?!keep [^,]+, do nothing).*)$/gm)].map((m) => m[1]);

/** The program with the line `help` of `said` followed. */
function follow(files: Files, { message }: Said, help: string): Files {
  const edit = (file: string, change: (text: string) => string): Files => {
    const after = change(files[file]);
    expect(after, help).not.toBe(files[file]);
    return { ...files, [file]: after };
  };
  if (help.endsWith("add /** @impl */ above it")) {
    const [, name] = /To (?:use|go back to) (\S+),/.exec(help)!;
    const [, file, line] = [
      ...message.matchAll(/(\S+) \(([\w.-]+):(\d+)\) has no @impl tag/g),
    ].flatMap(([, of, ...at]) => (name === "it" || of === name ? [[of, ...at]] : []))[0];
    return edit(file, (text) =>
      text
        .split("\n")
        .map((l, i) => (i + 1 === Number(line) ? `/** @impl */ ${l}` : l))
        .join("\n")
    );
  }
  const untagged = /remove the @impl tag from (\w+)\. Other uses of \1 change too$/.exec(help)?.[1];
  if (untagged) {
    const tagged = new RegExp(`/\\*\\* @impl \\*/ ((export )?const ${untagged}\\b)`);
    const file = Object.keys(files).find((f) => tagged.test(files[f]))!;
    return edit(file, (text) => text.replace(tagged, "$1"));
  }
  const named = /import (\w+) by name\. Other uses in this file can change too$/.exec(help)?.[1];
  const imports = [...help.matchAll(/import (?:\w+|\{[^}]*\}) from "[^"]*"/g)].map(([i]) => i);
  if (named) {
    const name = named === "it" ? /To (?:use|keep) (\w+)/.exec(help)![1] : named;
    const file = Object.keys(files).find((f) => files[f].includes(`export const ${name}:`));
    const from = file ? `./${file.replace(".ts", ".js")}` : "@typesugar/std";
    imports.push(`import { ${name} } from "${from}"`);
  }
  const typeOnly = [...help.matchAll(/import (\w+) without `type`/g)].map(([, name]) => name);
  const declared = /declare: (.*)$/.exec(help)?.[1];
  return edit("main.ts", (text) => {
    const [first, ...rest] = text.split("\n// ---\n");
    const without = typeOnly.reduce((t, name) => t.replace(`type ${name}`, name), first);
    const head = [...imports.map((i) => `${i};`), without, ...(declared ? [declared] : [])];
    return [head.join("\n"), ...rest].join("\n// ---\n");
  });
}

/** Every line of the messages for `files`, each followed on its own. */
function followAll(files: Files): { said: string[]; helps: string[] } {
  const all = saidOf(files);
  const helps: string[] = [];
  for (const said of all) {
    for (const help of helpsOf(said)) {
      helps.push(help);
      const next = follow(files, said, help);
      const added = next["main.ts"].split("\n").length - files["main.ts"].split("\n").length;
      const left = saidOf(next).filter(
        ({ message, text, line }) =>
          !message.startsWith("[TS905") ||
          (message.slice(0, 8) === said.message.slice(0, 8) &&
            text === said.text &&
            line === said.line + added)
      );
      expect(
        left.map((s) => s.message),
        help
      ).toEqual([]);
      const { code } = transformAll(next);
      expect(typecheck(code), help).toEqual([]);
      expect(() => run(code, "main.ts", { "@typesugar/std": std }).check?.(), help).not.toThrow();
    }
  }
  return { said: all.map((s) => s.message), helps };
}

/** Imports and instances, then what uses them: a declared line goes between the two. */
const program = (above: string, uses: string, others: Files = {}): Files => ({
  ...others,
  "main.ts": `import { derive, summon } from "typesugar";\n${above}\n// ---\n${uses}\nexport { derive, summon };`,
});

const X = `import type { Clone, Eq } from "@typesugar/std";
export interface X { n: number }
`;
const cloneX = `/** @impl */ export const cX: Clone<X> = { clone: (x) => ({ n: x.n }) };`;
const cloneXNull = `/** @impl */ export const cN: Clone<X | null> = { clone: (x) => x };`;
const eqOf = (name: string, type: string, body = "a === b"): string =>
  `export const ${name}: Eq<${type}> = { equals: (a, b) => ${body}, notEquals: (a, b) => !(${body}) };`;
const eqX = `/** @impl */ ${eqOf("eqX", "X", "a.n === b.n")}`;

describe("a field that can be null", () => {
  const CHECK = `export const check = () => [B.Clone.clone({ f: null }), B.Clone.clone({ f: { n: 1 } }), B.Clone.clone({})];`;
  const uses = `/** @derive(Clone) */ export interface B { f?: X | null }\n${CHECK}`;

  it("is never given an instance that throws for null", () => {
    const { said, helps } = followAll(program(`${X}${cloneX}\n${cloneXNull}`, uses));
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("[TS9054] `f` is now copied by cN. typesugar 0.5 used cX");
    expect(helps).toEqual(["To use cX, remove the @impl tag from cN. Other uses of cN change too"]);
  });

  it("the same where both are imported", () => {
    const files = {
      "x.ts": `${X}${cloneX}`,
      "n.ts": `import type { Clone } from "@typesugar/std";\nimport type { X } from "./x.js";\n${cloneXNull}`,
    };
    const both = `import type { Clone } from "@typesugar/std";\nimport { cX, type X } from "./x.js";\nimport { cN } from "./n.js";\nvoid cX; void cN;`;
    expect(followAll(program(both, uses, files)).helps).toEqual([
      "To use cX, remove the @impl tag from cN. Other uses of cN change too",
    ]);
  });

  it("the same for TS9053", () => {
    const files = {
      "x.ts": `${X}${cloneX}`,
      "n.ts": `import type { Clone } from "@typesugar/std";\nimport type { X } from "./x.js";\n${cloneXNull}`,
    };
    const { said, helps } = followAll(
      program(
        `import type { Clone } from "@typesugar/std";\nimport { cX, type X } from "./x.js";\nimport "./n.js";\nvoid cX;`,
        uses,
        files
      )
    );
    expect(said[0]).toContain("[TS9053]");
    expect(helps).toEqual([
      "To keep it, import cN by name. Other uses in this file can change too",
      "To use cX, remove the @impl tag from cN. Other uses of cN change too",
    ]);
  });

  it("nor is one that is not optional", () => {
    const files = {
      "x.ts": `${X}${cloneX}`,
      "n.ts": `import type { Clone } from "@typesugar/std";\nimport type { X } from "./x.js";\n${cloneXNull}`,
    };
    const { said, helps } = followAll(
      program(
        `import type { Clone } from "@typesugar/std";\nimport { cX, type X } from "./x.js";\nimport "./n.js";\nvoid cX;`,
        `/** @derive(Clone) */ export interface A { f: X | null }
export const check = () => A.Clone.clone({ f: null });`,
        files
      )
    );
    expect(said[0]).toContain("[TS9053]");
    expect(helps).toEqual([
      "To keep it, import cN by name. Other uses in this file can change too",
      "To use cX, remove the @impl tag from cN. Other uses of cN change too",
    ]);
  });
});

describe("what the messages ask again", () => {
  it("is not heard: a derive warns once of what it copies by reference", () => {
    const uses = `export class Open { constructor(readonly n: number) {} }
/** @derive(Clone) */ export interface B { f?: X | null; open: Open }`;
    const files = program(`${X}${cloneX}\n${cloneXNull}`, uses);
    const said = transformAll(files, only).diagnostics["main.ts"];
    expect(said.filter((d) => d.includes("TS9054"))).toHaveLength(1);
    expect(said.filter((d) => d.includes("by reference"))).toHaveLength(1);
  });
});

describe("no line, where none works, but what each instance is for", () => {
  it("an instance for more than the optional field's type", () => {
    const maybe = `/** @impl */ ${eqOf("eqMaybe", "X | undefined")}`;
    const uses = "/** @derive(Eq) */ export interface W { a?: X }";
    const { said, helps } = followAll(program(`${X}${maybe}\n${eqX}`, uses));
    expect(said).toEqual([
      `[TS9054] \`a\` is now compared by eqX. typesugar 0.5 used eqMaybe
  = note: eqMaybe (main.ts:4) is for X | undefined and eqX (main.ts:5) is for X`,
    ]);
    expect(helps).toEqual([]);
  });

  it("instances for other types of a typeclass of two", () => {
    const codec = `/** @typeclass */ export interface Codec<A, Out = string> { enc(a: A): Out }
export interface User { id: number }
/** @impl */ export const userText: Codec<User> = { enc: (a) => String(a.id) };
/** @impl */ export const userBytes: Codec<User, number[]> = { enc: (a) => [a.id] };`;
    const { said, helps } = followAll(
      program(codec, "export const c = summon<Codec<User, number[]>>();")
    );
    expect(said).toHaveLength(1);
    expect(said[0]).toContain(
      "userText (main.ts:4) is for User, string and userBytes (main.ts:5) is for User, number[]"
    );
    expect(helps).toEqual([]);
  });
});

describe("a line that works", () => {
  it("imports what it names", () => {
    const close = eqOf("close", "Color");
    const { helps } = followAll(
      program(
        `import type { Eq } from "@typesugar/std";\nexport enum Color { Red, Blue }\n${close}`,
        "export const eq = summon<Eq<Color>>();"
      )
    );
    expect(helps).toEqual([
      "To use it, add /** @impl */ above it",
      'To keep eqNumber, import { eqNumber } from "@typesugar/std" and declare: /** @impl */ const eqColor: Eq<Color> = eqNumber;',
    ]);
  });

  it("adds the tag, or says to import a type as a value too, where its companion is needed", () => {
    const files = {
      "money.ts": `import type { Eq } from "@typesugar/std";\n/** @derive(Eq) */ export interface Money { cents: number }`,
    };
    const { helps } = followAll(
      program(
        `import type { Eq } from "@typesugar/std";
import { type Money } from "./money.js";
${eqOf("eqMine", "Money", "a.cents === b.cents")}`,
        "export const eq = summon<Eq<Money>>();",
        files
      )
    );
    expect(helps).toEqual([
      "To use it, add /** @impl */ above it",
      "To keep Money.Eq, import Money without `type` and declare: /** @impl */ const eqMoney: Eq<Money> = Money.Eq;",
    ]);
  });

  it("for an operator, declares what importing by name isn't enough for", () => {
    const files = {
      "money.ts": `import type { Eq } from "@typesugar/std";
export interface Money { cents: number }
/** @impl */ ${eqOf("eqCents", "Money", "a.cents === b.cents")}`,
    };
    const { helps } = followAll(
      program(
        `import "@typesugar/std/syntax/eq/ops";
import type { Eq } from "@typesugar/std";
import type { Money } from "./money.js";
${eqOf("eqMine", "Money", "true")}`,
        "export const same = (a: Money, b: Money) => a === b;",
        files
      )
    );
    expect(helps).toEqual([
      "To use it, add /** @impl */ above it",
      'To keep eqCents, import { eqCents } from "./money.js" and declare: /** @impl */ const eqMoney: Eq<Money> = eqCents;',
    ]);
  });

  it("a type of two, which the old instance's type takes", () => {
    const codec = `/** @typeclass */ export interface Codec<A, Out = string> { enc(a: A): Out }
/** @impl */ export const text: Codec<Date> = { enc: () => "text" };
/** @impl */ export const bytes: Codec<Date, unknown> = { enc: () => [1] };`;
    const files = { "codec.ts": codec };
    const { helps } = followAll(
      program(
        `import { bytes, type Codec } from "./codec.js";
/** @impl */ export const near: Codec<Date> = { enc: () => "near" };
void bytes;`,
        "export const c = summon<Codec<Date, unknown>>();",
        files
      )
    );
    expect(helps).toEqual([
      "To use near here, declare: /** @impl */ const codecDateUnknown: Codec<Date, unknown> = near;",
    ]);
  });
});

describe("a line that doesn't work isn't given", () => {
  it("an import of a name that the file has for something else", () => {
    const files = {
      "x.ts": "export enum Color { A, B }",
      "n.ts": `import type { Eq } from "@typesugar/std";
import type { Color } from "./x.js";
/** @impl */ ${eqOf("eqFar", "Color")}`,
    };
    const { said, helps } = followAll(
      program(
        `import type { Eq } from "@typesugar/std";
import type { Color } from "./x.js";
import "./n.js";
export const eqFar = "mine";`,
        "export const eq = summon<Eq<Color>>();",
        files
      )
    );
    expect(said[0]).toContain("[TS9053] This Eq<Color> is eqFar");
    expect(helps).toEqual([
      'To use eqNumber, import { eqNumber } from "@typesugar/std" and declare: /** @impl */ const eqColor: Eq<Color> = eqNumber;',
    ]);
  });

  it("a declaration for a type that the call infers from an empty value", () => {
    const codec = `/** @typeclass */ export interface Codec<A, Out = string> { enc(a: A): Out }
export interface Dog { bark: string }
/** @impl Codec<Dog> */ export const text = { enc: (a) => a.bark } as Codec<Dog>;`;
    const files = {
      "codec.ts": codec,
      "none.ts": `import type { Codec, Dog } from "./codec.js";
/** @impl */ export const none: Codec<Dog, undefined> = { enc: () => undefined };`,
    };
    const { said, helps } = followAll(
      program(
        `import { implicit } from "typesugar";
import { text, type Codec, type Dog } from "./codec.js";
import { none } from "./none.js";
export function use<A, B>(a: A, b: B, c: Codec<A, B> = implicit()) { return [a, b, c]; }
void text; void none;`,
        'const dog: Dog = { bark: "" };\nexport const u = use(dog, undefined);',
        files
      )
    );
    expect(said[0]).toContain("[TS9054] This Codec<Dog, undefined> is now none");
    expect(helps).toEqual([
      "To use text, remove the @impl tag from none. Other uses of none change too",
    ]);
  });
});
