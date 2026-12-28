/**
 * TS9232 for a form that is gone altogether (PEP-070 Wave 4): one error that
 * says what to write, no fix, and nothing is generated for it.
 */
import { describe, expect, it } from "vitest";
import { transform, unfixed } from "./retired-form-harness.js";

const REPO = "interface Repo { get(id: string): string }\n";
const TEST = "function t(a: number) { void a; }\n";
const SERVICE = "/** @service */\nexport interface Db { url(): string }\n";
const SUM = "const sum = { combine: (a: number, b: number) => a + b };\n";
const ROOT = "function root(x: number): number { return Math.sqrt(x); }\n";
const DOUBLE = "function double(n: number) { return n * 2; }\n";
const SHAPE = `declare const s: { kind: "circle"; r: number } | { kind: "dot" };\n`;

const FORMS: [name: string, code: string, message: string][] = [
  ...["@mock\n", "/** @mock */\n"].map((mock): [string, string, string] => [
    mock.trim(),
    `import { mock } from "@typesugar/testing";\n${mock}${REPO}`,
    "`@mock` was removed: write `mock<T>()`",
  ]),
  [
    "@testCases",
    `import { testCases } from "@typesugar/testing";\n@testCases([{ a: 1 }])\n${TEST}`,
    "`@testCases` was removed: write `testCases(test, [[…], […]])` after the function",
  ],
  [
    "@layer",
    `import { layer, service } from "@typesugar/effect";\n${SERVICE}@layer(Db)\nexport const live = { url: () => "x" };\n`,
    "`@layer` was removed: write `layer<Service, [Requires]>(impl)` around the implementation",
  ],
  [
    "@laws",
    `import { laws } from "@typesugar/contracts";\n@laws(() => [])\n${SUM}`,
    "`@laws` was removed: write `laws(instance, myLaws, { arbitrary })` in a test file",
  ],
  [
    "@config.when",
    `import { config } from "@typesugar/core";\n@config.when("debug")\nexport class Debug {}\n`,
    '`@config.when` was removed: write `/** @cfgAttr("condition") */`',
  ],
  [
    "@contract",
    `import { contract } from "@typesugar/contracts";\n@contract\n${ROOT}`,
    "`@contract` was removed: delete it, the `requires:` and `ensures:` blocks are enough",
  ],
  [
    "registerExtension",
    `import { registerExtension } from "typesugar";\n${DOUBLE}registerExtension("number", double);\n`,
    "`registerExtension` was removed: write `/** @extension */` on the declaration",
  ],
  [
    "registerExtensions",
    `import { registerExtensions } from "typesugar";\n${DOUBLE}registerExtensions("number", { double });\n`,
    "`registerExtensions` was removed: write `/** @extension */` on the declaration",
  ],
  [
    "match with handlers",
    `import { match } from "@typesugar/std";\n${SHAPE}export const n = match(s, { circle: (c) => c.r, dot: () => 0 });\n`,
    "`match(value, { … })` was removed: write `match(value).case(…).then(…)`",
  ],
];

describe("a form that was removed", () => {
  it.each(FORMS)("%s is one error, with what to write", (_name, code, message) => {
    expect(unfixed(code, message)).toBeTruthy();
    expect(transform(code).others).toEqual([]);
  });

  it("is no error in a file that opted out", () => {
    for (const [name, code] of FORMS) {
      expect(transform(`"use no typesugar";\n${code}`).retired, name).toEqual([]);
    }
  });

  it("is one error under the name the file imports it by", () => {
    const code = `import { mock as fake } from "@typesugar/testing";\n@fake\n${REPO}`;
    expect(transform(code).retired).toHaveLength(1);
  });

  it("is an error on a class member too", () => {
    const member = "m(n: number): number { requires: { n > 0; } return n; }";
    const { retired } = transform(
      `import { requires } from "@typesugar/contracts/syntax";\nexport class K {\n/** @contract */\n${member}\n}\n`
    );
    expect(retired.map((d) => d.data?.message)).toEqual([
      expect.stringContaining("`@contract` was removed"),
    ]);
  });

  it("a tag of the name with prose after it is documentation", () => {
    const prose = `/** @contract callers hold the lock */\nexport ${ROOT}/** @mock of the real store */\nexport ${REPO}`;
    const imports = `import "@typesugar/contracts";\nimport "@typesugar/testing";\n`;
    expect(transform(imports + prose).retired).toEqual([]);
  });

  it("a tag of the name is documentation in a file without typesugar", () => {
    const code = `/** @instance */\nexport const shared = { a: 1 };\n/** @contract */\nexport ${ROOT}`;
    expect(transform(code).retired).toEqual([]);
  });

  it("another function or decorator of the name is not it", () => {
    const own = `const mock = (..._: unknown[]): any => {};\nfunction registerExtension(..._: unknown[]) {}\n`;
    const { retired } = transform(
      `import "@typesugar/testing";\n${own}registerExtension("x");\n@mock\nclass C {}\nvoid C;\n`
    );
    expect(retired).toEqual([]);
  });
});
