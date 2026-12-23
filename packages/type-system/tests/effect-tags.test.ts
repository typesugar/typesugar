/** `/** @effect("io") *\/` says what `@effect("io")` says, about the function and to its callers. */
import { describe, it, expect } from "vitest";
import "../src/macros.js";
import { transformCode } from "../../transformer/src/pipeline.js";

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
      "a method",
      `class L {\n/** @effect("io") */\nlog() {}\n}\n/** @pure */\nfunction f(l: L) { l.log(); }`,
    ],
  ])("is seen by %s", (_, source) => {
    expect(errorsOf(source)).toEqual([
      expect.stringMatching(/@pure function 'f' cannot call @effect\("io"\) function 'log'/),
    ]);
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

  it("reports what is not the name of an effect", () => {
    expect(errorsOf(`/** @effect("io", 2) */\nfunction f() {}`)).toEqual([
      expect.stringMatching(/effect names as strings/),
    ]);
    expect(errorsOf(`/** @effect(IO) */\nfunction f() {}`)).toEqual([
      expect.stringMatching(/`IO` isn't one/),
    ]);
  });
});
