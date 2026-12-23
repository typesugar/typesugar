/**
 * TS9232 for a decorator whose macro is written as a JSDoc tag: one warning and
 * one fix for each declaration, and the tag compiles to the same code.
 */
import { describe, expect, it } from "vitest";
import { check as checkForm, fixed, transform, unfixed } from "./retired-form-harness.js";

/** But for these imports, which stay in the output of the decorator or of the tag, and TypeScript removes. */
const check = (code: string, messages: string[], expected: string) =>
  checkForm(code, messages, expected, /^import \{ (derive|Eq|Ord|defaultValue)\b.*$/gm);

const EQ = `import { derive } from "typesugar";\nimport { Eq, Ord } from "@typesugar/std";\n`;
const P = "export class P { constructor(public x: number) {} }\n";
const retired = (name: string, tag: string) =>
  `\`@${name}\` as a decorator is a retired form: write \`/** ${tag} */\``;
const DERIVE = retired("derive", "@derive(Eq)");

describe("a decorator that has a tag", () => {
  it("is the tag, on a class and on an interface", () => {
    const I = "export interface I { x: number }\n";
    check(
      `${EQ}@derive(Eq)\n${P}@derive(Eq, Ord)\n${I}`,
      [DERIVE, retired("derive", "@derive(Eq, Ord)")],
      `${EQ}/** @derive(Eq) */\n${P}/** @derive(Eq, Ord) */\n${I}`
    );
  });

  it("goes in the comment that is there, on its line or another", () => {
    check(
      `${EQ}/** A point. */\n@derive(Eq) ${P}/**\n * Another.\n */\n@derive(Eq)\n${P.replace("P", "Q")}`,
      [DERIVE, DERIVE],
      `${EQ}/**\n * A point.\n * @derive(Eq)\n */\n${P}/**\n * Another.\n * @derive(Eq)\n */\n${P.replace("P", "Q")}`
    );
  });

  it("goes with the others on its declaration, in one fix", () => {
    const T = "export interface Ring<A> { plus(a: A, b: A): A }\n";
    check(
      `${EQ}import { reflect } from "typesugar";\n@derive(Eq)\n@reflect\n${P}`,
      [DERIVE],
      `${EQ}import { reflect } from "typesugar";\n/**\n * @derive(Eq)\n * @reflect\n */\n${P}`
    );
    // In the order they are written, not the one they expand in.
    const { messages, text } = fixed(
      `${EQ}import { reflect } from "typesugar";\n@reflect\n@derive(Eq)\n${P}`
    );
    expect(messages).toEqual([retired("reflect", "@reflect")]);
    expect(text).toContain(" * @reflect\n * @derive(Eq)\n");
    // The name is the macro's, not the import's.
    const TC = `import { typeclass as tc } from "@typesugar/typeclass";\n`;
    const result = fixed(`${TC}@tc\n${T}`);
    expect(result).toEqual({
      messages: [retired("typeclass", "@typeclass")],
      text: `${TC}/** @typeclass */\n${T}`,
    });
    expect(transform(result.text).code).toContain("const Ring");
  });

  it("goes when another package's decorator stays", () => {
    const LOG = "const log = (..._: unknown[]): any => {};\n";
    const { messages, text } = fixed(`${EQ}${LOG}@log\n@derive(Eq)\n${P}`);
    expect(messages).toEqual([DERIVE]);
    expect(text).toBe(`${EQ}${LOG}/** @derive(Eq) */\n@log\n${P}`);
    expect(transform(text).code).toContain("eq");
  });

  it("runs beside a decorator that stays, and on a contract block", () => {
    const INVARIANT = `import { invariant } from "@typesugar/contracts";\n`;
    const stays = "@invariant((self) => self.x >= 0)\n";
    for (const [before, after] of [
      [`${stays}@derive(Eq)\n`, `/** @derive(Eq) */\n${stays}`],
      [`@derive(Eq)\n${stays}`, `/** @derive(Eq) */\n${stays}`],
    ]) {
      check(`${EQ}${INVARIANT}${before}${P}`, [DERIVE], `${EQ}${INVARIANT}${after}${P}`);
    }
    const sum = (written: string) =>
      `import "@typesugar/contracts/syntax";\nimport { tailrec } from "typesugar";\n${written}\nexport function sum(n: number, acc = 0): number {\n  requires: { n >= 0; }\n  return n === 0 ? acc : sum(n - 1, acc + n);\n}\n`;
    check(sum("@tailrec"), [retired("tailrec", "@tailrec")], sum("/** @tailrec */"));
  });

  it("joins the tags that are there, which are no decorators", () => {
    const IMPORT = `import { reflect } from "typesugar";\n`;
    check(
      `${EQ}${IMPORT}/** @reflect */\n@derive(Eq)\n${P}`,
      [DERIVE],
      `${EQ}${IMPORT}/**\n * @reflect\n * @derive(Eq)\n */\n${P}`
    );
  });

  it("is left where its macro has a tag, which is ignored until the decorator goes", () => {
    const at = (tag: string) =>
      `import { reflect } from "typesugar";\n/** ${tag} */\n@reflect\n${P}`;
    const message = "`@reflect` as a decorator is a retired form: write a JSDoc tag";
    for (const tag of ["@reflect so that the form can list its fields", "@reflect"]) {
      expect(unfixed(at(tag), message)).toMatch(/^The comment has a `@reflect` tag, which counts/);
    }
    // A name that both derive is derived once.
    check(
      `${EQ}/** @derive(Eq) */\n@derive(Eq, Ord)\n${P}`,
      [retired("derive", "@derive(Eq, Ord)")],
      `${EQ}/**\n * @derive(Eq)\n * @derive(Eq, Ord)\n */\n${P}`
    );
  });

  it("is left beside another of its macro that can't be a tag", () => {
    const { retired: all } = transform(
      `import { cfgAttr } from "typesugar";\ndeclare const mode: string;\n@cfgAttr("!debug")\n@cfgAttr(mode)\n${P}`
    );
    expect(all.map((d) => [d.data!.help, d.data!.fixes])).toEqual([
      [expect.stringMatching(/^Another `@cfgAttr` here can't be a tag/), []],
      ["A tag can hold only names and literals.", []],
    ]);
  });

  it("goes with the others on a declaration that cfgAttr removes", () => {
    const CFG = `import { cfgAttr } from "typesugar";\n${EQ}`;
    check(
      `${CFG}@cfgAttr("debug")\n@derive(Eq)\n${P}export {};\n`,
      [retired("cfgAttr", '@cfgAttr("debug")')],
      `${CFG}/**\n * @cfgAttr("debug")\n * @derive(Eq)\n */\n${P}export {};\n`
    );
  });

  it("is left where a class member's tag does nothing, and rewritten where it works", () => {
    const pure = (written: string) =>
      `import { pure } from "@typesugar/type-system";\nexport class A {\n  ${written}\n  add(a: number, b: number): number { return a + b; }\n}\n`;
    check(pure("@pure"), [retired("pure", "@pure")], pure("/** @pure */"));
    const tailrec = `import { tailrec } from "typesugar";\nexport class A {\n  @tailrec\n  sum(n: number, acc = 0): number { return n === 0 ? acc : this.sum(n - 1, acc + n); }\n}\n`;
    expect(transform(tailrec).retired).toEqual([]);
  });
});

describe("arguments", () => {
  const ONLY_LITERALS = "A tag can hold only names and literals.";
  const IMPL = "`@impl` as a decorator is a retired form: write a JSDoc tag";
  const TC = `import { impl, typeclass } from "@typesugar/typeclass";\n/** @typeclass */\nexport interface Show<A> { show(a: A): string }\n`;
  const show = `export const showNumber: Show<number> = { show: String };\n`;
  it.each([`@impl("Show<number>")`, `@impl()`])("of %s", (written) => {
    const tag = written === "@impl()" ? "@impl" : "@impl Show<number>";
    check(`${TC}${written}\n${show}`, [retired("impl", tag)], `${TC}/** ${tag} */\n${show}`);
  });

  it("of impl, as two names", () => {
    const at = (written: string) =>
      `${TC}export class Dot { x = 1; }\n${written}\nexport const dot: Show<Dot> = { show: () => "." };\n`;
    check(
      at("@impl(Show, Dot)"),
      [retired("impl", "@impl Show<Dot>")],
      at("/** @impl Show<Dot> */")
    );
  });

  it("of impl that end the comment are left, with why", () => {
    const written = `@impl('Show<"*/">')`;
    expect(unfixed(`${TC}${written}\n${show}`, IMPL)).toBe(ONLY_LITERALS);
  });

  it("keep their brackets when there are none", () => {
    const at = (written: string) =>
      `import { effect } from "@typesugar/type-system";\n${written}\nexport function f(): void {}\n`;
    check(at("@effect()"), [retired("effect", "@effect()")], at("/** @effect() */"));
  });

  it("of phantom's transitions stay, under the name of the import", () => {
    const at = (written: string, transition: string) =>
      `import { phantom, transition as to } from "@typesugar/type-system";\n${written}\nexport class Door { ${transition} open(): void {} }\n`;
    const written = at("@phantom", `@to("shut", "open")`);
    const tagged = at("/** @phantom */", `@to("shut", "open")`);
    check(written, [retired("phantom", "@phantom")], tagged);
    expect(transform(tagged).code).not.toBe(transform(at("/** @phantom */", "")).code);
    expect(transform(tagged).code).toMatch(/shut.*open/s);
  });

  it("of effect, which alone is documentation as a tag", () => {
    const at = (written: string) =>
      `import { effect } from "@typesugar/type-system";\n/** @effect("io") */\nfunction io(): void {}\n${written}\nexport function quiet(): void { io(); }\n`;
    check(at("@effect"), [retired("effect", "@effect()")], at("/** @effect() */"));
  });

  it("of cfgAttr", () => {
    const at = (written: string) =>
      `import { cfgAttr } from "typesugar";\n${written}\nexport function f(): number { return 1; }\n`;
    check(
      at(`@cfgAttr("debug")`),
      [retired("cfgAttr", `@cfgAttr("debug")`)],
      at(`/** @cfgAttr("debug") */`)
    );
  });

  it("that a tag can't pass are left, with why", () => {
    expect(
      unfixed(
        `import { cfgAttr } from "typesugar";\nconst on = "debug";\n@cfgAttr(on)\nexport function f(): number { return 1; }\n`,
        "`@cfgAttr` as a decorator is a retired form: write a JSDoc tag"
      )
    ).toBe(ONLY_LITERALS);
  });

  it("of derive, under the names of the imports", () => {
    const at = (written: string) =>
      `import { derive as d } from "typesugar";\nimport { Eq as Same } from "@typesugar/std";\n${written}\n${P}`;
    check(at("@d(Same)"), [retired("derive", "@derive(Same)")], at("/** @derive(Same) */"));
  });

  it("of derive that the file doesn't import are left, with why", () => {
    expect(
      unfixed(
        `import { derive } from "typesugar";\n@derive(Eq)\n${P}`,
        "`@derive` as a decorator is a retired form: write a JSDoc tag"
      )
    ).toBe("Import Eq in this file: a tag derives only what the file imports.");
  });
});

describe("the fields of a codec", () => {
  const CODEC = `import { codec, defaultValue, renamed, since } from "@typesugar/codec";\n`;
  const SINCE = retired("since", "@since(2)");

  it("have the tags of their decorators", () => {
    check(
      `${CODEC}@codec(2)
export class User {
  /** Mail. */
  @since(2) @defaultValue("none") email!: string;
  @renamed(2, "nick")
  name!: string;
}
`,
      [SINCE, retired("renamed", '@renamed(2, "nick")'), retired("codec", "@codec(2)")],
      `${CODEC}/** @codec(2) */
export class User {
  /**
   * Mail.
   * @since(2)
   * @defaultValue("none")
   */
  email!: string;
  /** @renamed(2, "nick") */
  name!: string;
}
`
    );
  });

  it("are reported once when two classes have them", () => {
    const { retired: all } = transform(
      `${CODEC}class Base {
  @since(2) @defaultValue("") email!: string;
}
/** @codec(2) */ export class A extends Base { a!: string }
/** @codec(2) */ export class B extends Base { b!: string }\n`
    );
    expect(all.map((d) => d.data!.message)).toEqual([SINCE]);
  });

  it("are left alone while one of them is wrong", () => {
    const { retired: all, others } = transform(
      `${CODEC}/** @codec(2) */\nexport class User {\n  @since("2") email!: string;\n}\n`
    );
    expect(all).toEqual([]);
    expect(others).toEqual(["[typesugar] @since(version) requires a numeric literal version"]);
  });

  it("keep a default that isn't a literal, and the fix writes the others", () => {
    const fields = (since: string) =>
      `${CODEC}const NONE = "none";\n/** @codec(2) */\nexport class User {\n  ${since} email!: string;\n}\n`;
    const DEFAULT = "`@defaultValue` as a decorator is a retired form: write a JSDoc tag";
    const { messages, text } = fixed(fields("@since(2) @defaultValue(NONE)"));
    expect(messages).toEqual([SINCE, DEFAULT]);
    expect(text).toBe(fields("/** @since(2) */\n  @defaultValue(NONE)"));
    expect(transform(text).others).toEqual([]);
    expect(unfixed(text, DEFAULT)).toContain("`codecSchema<T>(version, { field: value })`");
  });
});

describe("no fix", () => {
  it.each([
    ["a comment after it", `@derive(Eq) // both\n${P}`],
    ["a comment inside it", `@derive(/* fields */ Eq)\n${P}`],
    ["a directive for the next line", `// @ts-ignore\n@derive(Eq)\n${P}`],
    ["something before it on its line", `export {}; @derive(Eq) ${P}`],
    [
      "an example that its comment ends with",
      `/**\n * \`\`\`ts\n * new P(1)\n */\n@derive(Eq)\n${P}`,
    ],
  ])("with %s", (_, code) => {
    expect(unfixed(EQ + code, DERIVE)).toBe(
      "Put `@derive(Eq)` on a line of the JSDoc comment above the declaration."
    );
  });
});

it("no fix for a member that a field without a semicolon would go on in", () => {
  const at = (field: string, member: string) =>
    `import { effect } from "@typesugar/type-system";\nconst y = "y";\nexport class A {\n  x = [1]${field}\n  @effect("io")\n  ${member}\n}\n`;
  const IO = retired("effect", '@effect("io")');
  unfixed(at("", "[y](): number { return 1; }"), IO);
  unfixed(at("", "*run(): Generator<number> { yield 1; }"), IO);
  unfixed(at("", "in(): number { return 1; }"), IO);
  expect(fixed(at("", "input(): number { return 1; }")).text).toContain('/** @effect("io") */');
  expect(fixed(at(";", "[y](): number { return 1; }")).text).toContain('/** @effect("io") */');
});

describe("no warning", () => {
  it.each([
    ["on a class expression, which has no JSDoc", `export const A = @derive(Eq) class { x = 1; };`],
    [
      "of another macro on a class expression",
      `import { reflect } from "typesugar";\nexport const A = @reflect class { x = 1; };`,
    ],
    ["in a scope that opts out", `"use no typesugar";\n@derive(Eq)\n${P}`],
    ["for a tag", `/** @derive(Eq) */\n${P}`],
  ])("%s", (_, code) => {
    const text = code.startsWith(`"use`) ? code.replace("\n", `\n${EQ}`) : EQ + code;
    expect(transform(text).retired).toEqual([]);
  });
});
