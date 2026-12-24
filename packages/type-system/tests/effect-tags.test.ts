/** `/** @effect("io") *\/` says what `@effect("io")` says, about the function and to its callers. */
import { describe, it, expect } from "vitest";
import "../src/macros.js";
import * as ts from "typescript";
import { TransformationPipeline, transformCode } from "../../transformer/src/pipeline.js";

let counter = 0;
function errorsOf(source: string): string[] {
  return transformCode(`import { pure, effect } from "@typesugar/type-system";\n${source}\n`, {
    fileName: `/virtual/effect-tags-${counter++}.ts`,
  })
    .diagnostics.filter((d) => d.severity === "error")
    .map((d) => d.message);
}

describe("@effect as a JSDoc tag", () => {
  const log = `/** @effect("io") */\nfunction log(m: string) {}\n`;

  it.each([
    ["a tagged pure caller", `${log}/** @pure */\nfunction f() { log("x"); }`],
    ["a decorated pure caller", `${log}@pure function f() { log("x"); }`],
    [
      "a decorated callee",
      `@effect("io") function log() {}\n/** @pure */\nfunction f() { log(); }`,
    ],
    ["a callee below", `/** @pure */\nfunction f() { log("x"); }\n${log}`],
    [
      "a callee decorated under another name",
      `import { effect as doing } from "@typesugar/type-system";\n@doing("io") function log() {}\n/** @pure */\nfunction f() { log(); }`,
    ],
    [
      "a method",
      `class L {\n/** @effect("io") */\nlog() {}\n}\n/** @pure */\nfunction f(l: L) { l.log(); }`,
    ],
  ])("is seen by %s", (_, source) => {
    expect(errorsOf(source)).toEqual([
      expect.stringMatching(/@pure function 'f' cannot call @effect\("io"\) function 'log'/),
    ]);
  });

  it("isn't another decorator called `effect`", () => {
    const { diagnostics } = transformCode(
      `import { pure } from "@typesugar/type-system";
const effect = (..._: string[]): any => {};
class L { @effect("io") log() {} }
/** @pure */
function f(l: L) { l.log(); }\n`,
      { fileName: `/virtual/effect-tags-${counter++}.ts` }
    );
    expect(diagnostics.map((d) => d.message)).toEqual([]);
  });

  it.each([
    ["a .d.ts, which may have lost the import", "lib.d.ts", "", true],
    ["a file that imports the macros", "lib.ts", `import "@typesugar/type-system";\n`, true],
    ["not from a file that doesn't", "lib.ts", "", false],
  ])("is read from another file: %s", (_, name, imports, read) => {
    const body = name.endsWith(".d.ts") ? ";" : " {}";
    const declare = name.endsWith(".d.ts") ? "declare " : "";
    const main = "/virtual/effect-tags/main.ts";
    const files = new Map([
      [
        main,
        `import { pure } from "@typesugar/type-system";\nimport { log } from "./lib";\n/** @pure */\nexport function f() { log(); }\n`,
      ],
      [
        `/virtual/effect-tags/${name}`,
        `${imports}/** @effect("io") */\nexport ${declare}function log(): void${body}\n`,
      ],
    ]);
    const options = { moduleResolution: ts.ModuleResolutionKind.Bundler, noEmit: true };
    const pipeline = new TransformationPipeline(
      { ...options, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      [...files.keys()],
      {
        readFile: (f: string) => files.get(f) ?? ts.sys.readFile(f),
        fileExists: (f: string) => files.has(f) || ts.sys.fileExists(f),
      }
    );
    const errors = pipeline.transform(main).diagnostics.filter((d) => d.severity === "error");
    expect(errors.map((d) => d.message)).toEqual(
      read ? [expect.stringMatching(/cannot call @effect\("io"\) function 'log'/)] : []
    );
  });

  it("must name the effects of what a function or method calls", () => {
    expect(errorsOf(`${log}/** @effect("async") */\nfunction f() { log("x"); }`)).toEqual([
      expect.stringMatching(/effects \[io\] not declared in 'f'/),
    ]);
    expect(errorsOf(`${log}class C {\n/** @effect("async") */\nf() { log("x"); }\n}`)).toEqual([
      expect.stringMatching(/effects \[io\] not declared in 'f'/),
    ]);
    expect(errorsOf(`${log}/** @effect("async", "io") */\nfunction f() { log("x"); }`)).toEqual([]);
  });

  it("is only a word in prose", () => {
    for (const text of ["@effect of the change", 'Has an @effect("io") here', "@effect (see io)"]) {
      expect(
        errorsOf(`/** ${text} */\nfunction log() {}\n/** @pure */\nfunction f() { log(); }`),
        text
      ).toEqual([]);
    }
  });

  it.each([
    "/** @effect clears the cache */ f = 1;",
    "/** @effect clears the cache */ f = () => {};",
    "/** @effect clears the cache */ get f() { return 1; }",
    "/** @effect registers listeners */ constructor() {}",
    "/** @effect Writes the file. */ async save() {}",
  ])("is documentation on a class member without a list: %s", (member) => {
    const source = `import "@typesugar/type-system";\nexport class C {\n${member}\n}\n`;
    const { diagnostics } = transformCode(source, { fileName: "/virtual/effect-prose.ts" });
    expect(diagnostics.filter((d) => /effect/.test(d.message))).toEqual([]);
  });

  it.each([
    ["io", `"io"`],
    [`"io", "async"`, `"io", "async"`],
    ["io async", `"io", "async"`],
    ["'dom'", `"dom"`],
    ["(io)", `"io"`],
    [`["io", "async"]`, `"io", "async"`],
    ["{io}", `"io"`],
    ["io.", `"io"`],
    ["io: writes", undefined],
    ["io-bound", undefined],
    ["io é", undefined],
    ["io writes the log", undefined],
    ["io, writes", undefined],
    ["myown", undefined],
    ["", undefined],
  ])("is a warning when its text is only built-in names: @effect %s", (text, names) => {
    const comments = [`/** @effect ${text} */`, `/**\n * @effect ${text}\n * @returns it\n */`];
    for (const comment of comments) {
      for (const code of [
        `${comment}\nexport function f() {}`,
        `${comment}\nexport const f = 1;`,
        `export class C {\n${comment}\nf() {}\n}`,
      ]) {
        const { diagnostics } = transformCode(`import "@typesugar/type-system";\n${code}\n`, {
          fileName: "/virtual/effect-names.ts",
        });
        expect(diagnostics.map((d) => `${d.severity} ${d.message}`)).toEqual(
          names
            ? [
                `warning [typesugar] Write @effect(${names}). Without parentheses it is documentation.`,
              ]
            : []
        );
      }
    }
  });

  it("needs a name in its list, and a function or method", () => {
    const messages = (member: string) =>
      transformCode(`import "@typesugar/type-system";\nexport class C {\n${member}\n}\n`, {
        fileName: "/virtual/effect-list.ts",
      }).diagnostics.map((d) => d.message);
    expect(messages("/** @effect() */\nf() {}")).toContainEqual(
      expect.stringMatching(/at least one effect name/)
    );
    expect(messages(`/** @effect("io") */\nf = 1;`)).toEqual([
      expect.stringMatching(/only be applied to functions and methods/),
    ]);
  });

  it("reports what is not the name of an effect", () => {
    expect(errorsOf(`/** @effect("io", 2) */\nfunction f() {}`)).toEqual([
      expect.stringMatching(/effect names as strings/),
    ]);
    expect(errorsOf(`/** @effect(IO) */\nfunction f() {}`)).toEqual([
      expect.stringMatching(/`IO` isn't one/),
    ]);
  });
});

describe("a decorator that a macro reads", () => {
  const OWN = `function mine(...names: string[]): any { return () => names; }\n`;
  const transform = (source: string) =>
    transformCode(source, { fileName: `/virtual/effect-tags-${counter++}.ts` });

  it("is @effect or @pure under the name that the file imports it by", () => {
    const callers = (effect: string, pure: string) =>
      `@${effect}("io") function log() {}\n@${pure} function f() { log(); }\n`;
    const { diagnostics } = transform(
      `import { pure as p, effect as fx } from "@typesugar/type-system";\n${callers("fx", "p")}`
    );
    const messages = diagnostics.map((d) => d.message);
    expect(messages.filter((m) => !m.includes("as a decorator is a retired form"))).toEqual([
      expect.stringMatching(/@pure function 'f' cannot call @effect\("io"\) function 'log'/),
    ]);
  });

  it("is not another function of the same name", () => {
    const { diagnostics } = transform(
      `import { pure } from "@typesugar/type-system";\n${OWN.replace("mine", "effect")}` +
        `class L { @effect("io") log() {} }\n/** @pure */\nfunction f(l: L) { l.log(); }\n`
    );
    expect(diagnostics.filter((d) => /cannot call/.test(d.message))).toEqual([]);
  });

  it("is @transition only where the file has no other one", () => {
    const door = (name: string) =>
      `/** @phantom */\nexport class Door { @${name}("shut", "open") open() {} }\n`;
    const IMPORT = `import { phantom, transition as moves } from "@typesugar/type-system";\n`;
    expect(transform(IMPORT + door("moves")).code).toContain("shut:");
    expect(transform(`import "@typesugar/type-system";\n${door("transition")}`).code).toContain(
      "shut:"
    );
    const own = `import "@typesugar/type-system";\n${OWN.replace("mine", "transition")}`;
    expect(transform(own + door("transition")).code).not.toContain("shut:");
  });
});
