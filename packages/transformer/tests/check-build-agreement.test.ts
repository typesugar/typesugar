/**
 * `typesugar check` hides a TypeScript error only where `typesugar build`
 * rewrites the code that causes it. Each case here is one where the
 * diagnostic suppression rules and the transformer used to decide
 * differently (round 6 of the PR #83 review):
 *
 * - The ExtensionMethodCall rule kept its own copy of the import-provider
 *   rules, without the transformer's checks (unopted module namespaces,
 *   default-lib members, `declare global` stubs, a typeclass instance for
 *   another type), and hid TS2339 on calls the build left as written: a
 *   TypeError at run time. It now calls the transformer's decision
 *   (`findImportedExtensionMatches`).
 * - A union instance (an `@impl` tag, `Describe<Shape>`) did not serve a receiver
 *   narrowed to a member (`if (t.kind === "circle") t.describe()`): check
 *   passed, the build left the call, and it threw.
 * - The OperatorOverload rule's TS2365 branch had its own instance lookup:
 *   it missed a const bound to a rewritten operator (`const p = a * b;
 *   p + a`) and a narrowed operand of a union instance, which the rewrite
 *   handles, and reported an error on code that builds and runs.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { spawnSync } from "child_process";
import { fileURLToPath } from "url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(pkgRoot, "..", "..");
const cliPath = path.join(pkgRoot, "dist", "cli.js");
const hasBuild = fs.existsSync(cliPath);

function makeProject(
  files: Record<string, string>,
  extraOptions: Record<string, unknown> = {}
): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-agree-"));
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"), "dir");
  fs.writeFileSync(
    path.join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        skipLibCheck: true,
        types: [],
        outDir: "out",
        rootDir: "src",
        ...extraOptions,
      },
      include: ["src"],
    })
  );
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({
      name: "fixture",
      private: true,
      type: "module",
      // The fixtures have no `import "typesugar/required"`; TS9705 is not under test.
      typesugar: { requiredGuard: "off" },
    })
  );
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
  return dir;
}

function cli(
  dir: string,
  command: "check" | "build" | "expand",
  ...args: string[]
): { status: number | null; output: string } {
  const r = spawnSync(process.execPath, [cliPath, command, ...args], {
    cwd: dir,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
  });
  return { status: r.status, output: (r.stdout ?? "") + (r.stderr ?? "") };
}

function run(dir: string, file: string): { status: number | null; output: string } {
  const r = spawnSync(process.execPath, [path.join(dir, "out", file)], {
    cwd: dir,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60_000,
  });
  return { status: r.status, output: (r.stdout ?? "") + (r.stderr ?? "") };
}

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

describe.skipIf(!hasBuild)(
  "ExtensionMethodCall: check reports what build leaves as written",
  () => {
    let dir: string;
    beforeAll(() => {
      dir = makeProject({
        // (a) A named import of a whole module namespace that never opted in.
        "src/ns-impl.ts": `export function shout(self: { v: number }): string { return "!" + self.v; }\n`,
        "src/ns.ts": `export * as NS from "./ns-impl.js";\n`,
        "src/a.ts": `import { NS } from "./ns.js";
const o = { v: 1 };
console.log(o.shout());
`,
        // (b) A member every function has from the standard library.
        "src/fn.ts": `export function helper(x: number): number { return x; }\n`,
        "src/b.ts": `import { helper } from "./fn.js";
const o = { v: 1 };
console.log(o.call(1));
`,
        // (c) A \`declare global\` stub seen through an imported value's apparent type.
        "src/stub.ts": `declare global { interface Number { twiceIt(x: unknown): number } }
export const LT = 1;
`,
        "src/c.ts": `import { LT } from "./stub.js";
const o = { v: 1 };
console.log(o.twiceIt(2));
`,
        // (d) A typeclass instance FOR another type (enum vs number).
        "src/show.ts": `/** @typeclass */
export interface Show<A> { show(a: A): string }
export enum Color { Red, Green }
/** @impl Show<Color> */
export const showColor: Show<Color> = { show: (c) => (c === Color.Red ? "red" : "green") };
`,
        "src/d.ts": `import { showColor } from "./show.js";
const n: number = 3;
console.log(n.show());
`,
      });
      dirs.push(dir);
    });

    let output = "";
    beforeAll(() => {
      output = cli(dir, "check").output;
    });
    it.each([
      ["a", "an unopted module namespace"],
      ["b", "a default-lib member (Function.prototype.call)"],
      ["c", "a declare-global stub"],
      ["d", "an instance for another type (enum Color vs number)"],
    ])("%s.ts: %s is reported (TS2339)", (file) => {
      expect(output).toMatch(new RegExp(`${file}\\.ts\\(3,\\d+\\): error TS2339`));
    });
  }
);

// PEP-064: an imported object or namespace supplies extension methods only
// when its import opts in (a JSDoc @extension tag, or `import * as X`), or
// it is a typeclass instance. A member taking `unknown` or an unconstrained
// `T` used to accept every receiver, so `user.info()` became `log.info(user)`
// and the suppression rule hid the TS2339.
const LOGGER = `export const log = { info(msg: unknown): string { return "info " + JSON.stringify(msg); } };
export const util = { identity<T>(x: T): T { return x; } };
`;

describe.skipIf(!hasBuild)(
  "PEP-064: imported objects are extension providers only when opted in",
  () => {
    let dir: string;
    let output = "";
    beforeAll(() => {
      dir = makeProject({
        "src/logger.ts": LOGGER,
        // Untagged: the calls are the mistakes they look like.
        "src/e.ts": `import { log, util } from "./logger.js";
const user = { id: 1 };
console.log(user.info());
console.log((5).identity());
`,
        // A library's utility object, untagged (\`name: string\`).
        "src/g.ts": `import { ZeroCostOptionOps } from "@typesugar/fp";
const name: string = "x";
console.log(name.isSome());
`,
        // A default import of an object, untagged.
        "src/h-lib.ts": `export default { info(msg: unknown): string { return String(msg); } };\n`,
        "src/h.ts": `import logger from "./h-lib.js";
const user = { id: 1 };
console.log(user.info());
`,
      });
      dirs.push(dir);
      output = cli(dir, "check").output;
    });

    it.each([
      ["e", 3, "a utility object member taking unknown"],
      ["e", 4, "a utility object member taking an unconstrained T"],
      ["g", 3, "a library object (ZeroCostOptionOps.isSome) on a string"],
      ["h", 3, "a default-imported object"],
    ])("%s.ts line %i: %s is reported (TS2339)", (file, line) => {
      expect(output).toMatch(new RegExp(`${file}\\.ts\\(${line},\\d+\\): error TS2339`));
    });
  }
);

describe.skipIf(!hasBuild)("PEP-064: a JSDoc @extension tag on the import opts in", () => {
  let dir: string;
  beforeAll(() => {
    dir = makeProject({
      "src/logger.ts": LOGGER,
      "src/h-lib.ts": `export default { info(msg: unknown): string { return "d " + String(msg); } };\n`,
      "src/f.ts": `/** @extension */
import { log, util } from "./logger.js";
const user = { id: 1 };
console.log(user.info());
console.log((5).identity());
`,
      "src/h.ts": `/**
 * The default export's methods, as extensions.
 * @extension
 */
import logger from "./h-lib.js";
console.log("x".info());
`,
    });
    dirs.push(dir);
  });

  it("check passes, the build rewrites the calls and runs, with no warning for the tag", () => {
    const c = cli(dir, "check");
    expect(c.output).not.toMatch(/error TS|warning|Unknown JSDoc/i);
    expect(c.status, c.output).toBe(0);
    const b = cli(dir, "build");
    expect(b.output).not.toMatch(/warning|Unknown JSDoc/i);
    expect(b.status, b.output).toBe(0);
    const out = fs.readFileSync(path.join(dir, "out", "f.js"), "utf-8");
    expect(out).toContain("log.info(user)");
    expect(out).toContain("util.identity(");
    const f = run(dir, "f.js");
    expect(f.status, f.output).toBe(0);
    expect(f.output).toBe('info {"id":1}\n5\n');
    const h = run(dir, "h.js");
    expect(h.status, h.output).toBe(0);
    expect(h.output).toBe("d x\n");
  });

  it("typesugar expand shows the rewrite, the tag kept on the import, with no warning", () => {
    const e = cli(dir, "expand", "--full", "src/f.ts");
    expect(e.status, e.output).toBe(0);
    expect(e.output).toContain("log.info(user)");
    expect(e.output).toContain("/** @extension */");
    expect(e.output).not.toMatch(/warning|Unknown JSDoc/i);
  });
});

describe.skipIf(!hasBuild)("PEP-064: two tagged imports providing one method are ambiguous", () => {
  let dir: string;
  beforeAll(() => {
    dir = makeProject({
      "src/logger.ts": LOGGER,
      "src/logger2.ts": `export const log2 = { info(msg: unknown): string { return String(msg); } };\n`,
      "src/amb.ts": `/** @extension */
import { log } from "./logger.js";
/** @extension */
import { log2 } from "./logger2.js";
const user = { id: 1 };
console.log(user.info());
`,
    });
    dirs.push(dir);
  });

  it("the build reports the ambiguity, naming both providers", () => {
    const b = cli(dir, "build");
    expect(b.output).toMatch(/Ambiguous extension method 'info'/);
    expect(b.output).toMatch(/log\.info \(from "\.\/logger\.js"\)/);
    expect(b.output).toMatch(/log2\.info \(from "\.\/logger2\.js"\)/);
  });
});

// The Wave 1 review cases: check reports what build leaves as written, or
// hides only what build rewrites.
describe.skipIf(!hasBuild)("PEP-064: check agrees with build on the review cases", () => {
  let dir: string;
  let check = "";
  beforeAll(() => {
    dir = makeProject({
      "src/logger.ts":
        LOGGER + `export function shout(s: string): string { return s.toUpperCase(); }\n`,
      // Type-only bindings are erased from the emit: never providers.
      "src/t1.ts": `/** @extension */
import type { log } from "./logger.js";
const user = { id: 1 };
console.log(user.info());
`,
      "src/t2.ts": `/** @extension */
import { type log } from "./logger.js";
const user = { id: 1 };
console.log(user.info());
`,
      "src/t3.ts": `import type * as L from "./logger.js";
console.log("hi".shout());
`,
      "src/t4.ts": `import type { shout } from "./logger.js";
console.log("hi".shout());
`,
      // impl(...) reads as a plain annotation in a .d.ts: untagged, not a provider.
      "src/tc.ts": `/** @typeclass */
export interface Describe<A> { describe(a: A): string }
export interface Color { r: number }
`,
      "src/inst.ts": `import type { Color } from "./tc.js";
function impl<T>(_spec: string, o: T): T { return o; }
export const describeColor = impl("Describe<Color>", { describe: (c: Color) => "rgb " + c.r });
`,
      "src/i1.ts": `import { describeColor } from "./inst.js";
import type { Color } from "./tc.js";
const c: Color = { r: 1 };
console.log(c.describe());
`,
      // A scope opted out of extensions: the rewrite leaves the call.
      "src/o1.ts": `/** @extension */
import { log } from "./logger.js";
const user = { id: 1 };
function f() {
  "use no typesugar extensions";
  return user.info();
}
console.log(f(), user.info());
`,
      // A local that shadows the import at the call: the rewrite would call it.
      "src/s1.ts": `/** @extension */
import { log } from "./logger.js";
import { shout } from "./logger.js";
const user = { id: 1 };
function f() {
  const log = { other: 1 };
  const shout = 2;
  const a = user.info();
  const b = "hi".shout();
  return [a, b, log, shout];
}
console.log(f(), user.info(), "x".shout());
`,
      // A property read is not a call: the rewrite leaves it.
      "src/p1.ts": `/** @extension */
import { log } from "./logger.js";
const user = { id: 1, infos: 2 };
const read = user.info;
console.log(read, user.info());
`,
      // Typeclass method sugar in a scope opted out of extensions.
      "src/m1.ts": `import { Eq } from "@typesugar/std";
import "@typesugar/std/syntax/eq/ops";
/** @derive(Eq) */
export interface Point { x: number }
const a: Point = { x: 1 };
const b: Point = { x: 1 };
function f() {
  "use no typesugar extensions";
  return a.equals(b);
}
console.log(a.equals(b), f());
`,
      // An @extension function registered by another file is not the global
      // of the same name in a file that doesn't import it.
      "src/esc-ext.ts": `export interface Html { s: string }
/** @extension */
export function escape(h: Html): string { return h.s.replace(/</g, "&lt;"); }
`,
      "src/esc.ts": `import type { Html } from "./esc-ext.js";
const h: Html = { s: "<b>" };
console.log(h.escape());
`,
      // An imported object without the tag.
      "src/ns.ts": `export const NumberExt = { clampTo(n: number, hi: number): number { return Math.min(hi, n); } };\n`,
      "src/n1.ts": `import "typesugar";
import { NumberExt } from "./ns.js";
export const own = NumberExt.clampTo(1, 2);
console.log((42).clampTo(10));
`,
      // TS2551 ("did you mean 'infos'?") on a call the build rewrites.
      "src/d1.ts": `/** @extension */
import { log } from "./logger.js";
const user = { id: 1, infos: 2 };
console.log(user.info());
`,
    });
    dirs.push(dir);
    check = cli(dir, "check").output;
  });

  it.each([
    ["t1", 4, "import type { log } with the tag"],
    ["t2", 4, "import { type log } with the tag"],
    ["t3", 2, "import type * as L"],
    ["t4", 2, "import type { shout } (a bare function)"],
    ["i1", 4, "an untagged impl(...) instance"],
    ["o1", 6, "a call in a scope opted out of extensions"],
    ["s1", 8, "an object import shadowed by a local"],
    ["s1", 9, "a function import shadowed by a local"],
    ["p1", 4, "a property read, not a call (TS2551)"],
    ["m1", 9, "typeclass method sugar opted out of extensions"],
    ["esc", 3, "a registered function not in scope (a global of that name is)"],
    ["n1", 4, "an untagged import of an object of functions"],
  ])("%s.ts line %i: %s is reported (TS2339)", (file, line) => {
    expect(check).toMatch(new RegExp(`${file}\\.ts\\(${line},\\d+\\): error TS(2339|2551)`));
  });

  it("the unshadowed and opted-in calls are rewritten, and the build output runs", () => {
    expect(check).not.toMatch(/o1\.ts\(8,\d+\): error/);
    expect(check).not.toMatch(/s1\.ts\(12,\d+\): error/);
    expect(check).not.toMatch(/p1\.ts\(5,\d+\): error/);
    expect(check).not.toMatch(/m1\.ts\(11,\d+\): error/);
    expect(check).not.toMatch(/d1\.ts\(\d+,\d+\): error/);
    cli(dir, "build");
    const esc = fs.readFileSync(path.join(dir, "out", "esc.js"), "utf-8");
    expect(esc).toContain("h.escape()");
    const d1 = fs.readFileSync(path.join(dir, "out", "d1.js"), "utf-8");
    expect(d1).toContain("log.info(user)");
    const r = run(dir, "d1.js");
    expect(r.status, r.output).toBe(0);
    expect(r.output).toBe('info {"id":1,"infos":2}\n');
  });
});

describe.skipIf(!hasBuild)("PEP-064 Wave 2: extension imports under noUnusedLocals", () => {
  // TypeScript doesn't count an extension call as a use of its import, so a
  // bare function (`"hi".shout()`) or a tagged object (`user.info()`) used
  // only that way was TS6133/TS6192 from \`typesugar check\`.
  let dir: string;
  let output = "";
  beforeAll(() => {
    dir = makeProject(
      {
        "src/logger.ts":
          LOGGER + `export function shout(s: string): string { return s.toUpperCase(); }\n`,
        "src/used.ts": `/** @extension */
import { log, util } from "./logger.js";
import { shout } from "./logger.js";
const user = { id: 1 };
console.log(user.info(), (5).identity(), "hi".shout());
`,
        // \`log\` is really unused here: still reported.
        "src/unused.ts": `import { shout, log } from "./logger.js";
console.log("hi".shout());
`,
      },
      { noUnusedLocals: true }
    );
    dirs.push(dir);
    output = cli(dir, "check").output;
  });

  it("an import used only through extension calls is not reported unused", () => {
    expect(output).not.toMatch(/[\\/]used\.ts\(\d+,\d+\): error/);
  });

  it("a binding no call uses is still reported", () => {
    expect(output).toMatch(/unused\.ts\(1,\d+\): error TS6(133|192)/);
  });

  it("the build runs", () => {
    const b = cli(dir, "build");
    expect(b.output).toMatch(/unused\.ts/);
    const r = run(dir, "used.js");
    expect(r.status, r.output).toBe(0);
    expect(r.output).toBe('info {"id":1} 5 HI\n');
  });
});

// The Wave 2 review cases: what counts as a use is what the rewrite does.
const PAIRS = `export interface Pair { a: number; b: number }
export const MkOps = { to(n: number, m: number): Pair { return { a: n, b: m }; } };
export const RevOps = { rev(p: Pair): Pair { return { a: p.b, b: p.a }; } };
`;

describe.skipIf(!hasBuild)("PEP-064 Wave 2: uses as the rewrite makes them", () => {
  let dir: string;
  let check = "";
  beforeAll(() => {
    dir = makeProject(
      {
        "src/logger.ts":
          LOGGER + `export function shout(s: string): string { return s.toUpperCase(); }\n`,
        "src/pairs.ts": PAIRS,
        // RevOps serves only a call whose receiver is itself an extension
        // call (the checker types it as an error; the rewrite recovers it).
        "src/chain.ts": `/** @extension */
import { MkOps } from "./pairs.js";
/** @extension */
import { RevOps } from "./pairs.js";
console.log(JSON.stringify((1).to(5).rev()));
`,
        // A receiver that is a variable bound to an extension call: the
        // rewrite recovers its type (Pair), so RevOps serves it, StrOps not.
        // An overloaded provider: its overload for the receiver gives the type.
        "src/over.ts": `import type { Pair } from "./pairs.js";
function to(n: number, m: number): Pair;
function to(s: string): string;
function to(a: number | string, m?: number): Pair | string {
  return typeof a === "string" ? a : { a, b: m ?? 0 };
}
export const OverOps = { to };
`,
        "src/overuse.ts": `/** @extension */
import { OverOps } from "./over.js";
/** @extension */
import { RevOps } from "./pairs.js";
console.log(JSON.stringify((1).to(5).rev()));
`,
        "src/strs.ts": `export const StrOps = { rev(s: string): string { return [...s].reverse().join(""); } };\n`,
        "src/var.ts": `/** @extension */
import { MkOps } from "./pairs.js";
/** @extension */
import { RevOps } from "./pairs.js";
/** @extension */
import { StrOps } from "./strs.js";
const r = (1).to(5);
console.log(JSON.stringify(r.rev()));
`,
        // The same export reached two ways: the rewrite uses the bare name,
        // so the namespace import is really unused.
        "src/twice.ts": `import { shout } from "./logger.js";
import * as L from "./logger.js";
console.log("hi".shout());
`,
        // A namespace import needs no tag.
        "src/ns.ts": `/** @extension */
import * as L from "./logger.js";
console.log("hi".shout());
`,
        // A file opted out of extensions: the call is left as written, so
        // the import is unused and the tag does nothing.
        "src/optout.ts": `"use no typesugar extensions";
/** @extension */
import { log } from "./logger.js";
export const f = () => ({ id: 1 }).info();
`,
      },
      { noUnusedLocals: true }
    );
    dirs.push(dir);
    check = cli(dir, "check").output;
  });

  it("chained receiver: no unused report and no warning, and the build runs", () => {
    expect(check).not.toMatch(/chain\.ts\(\d+,\d+\)/);
    const b = cli(dir, "build");
    expect(b.output).not.toMatch(/chain\.ts/);
    const r = run(dir, "chain.js");
    expect(r.status, r.output).toBe(0);
    expect(r.output).toBe('{"a":5,"b":1}\n');
  });

  it("a receiver bound to an extension call: only the provider the rewrite picks is used", () => {
    expect(check).toMatch(/var\.ts\(6,\d+\): error TS6133/);
    expect(check).not.toMatch(/var\.ts\([1-4],\d+\): error/);
    cli(dir, "build");
    const r = run(dir, "var.js");
    expect(r.status, r.output).toBe(0);
    expect(r.output).toBe('{"a":5,"b":1}\n');
  });

  it("an overloaded provider in a chain: the next provider is used", () => {
    expect(check).not.toMatch(/overuse\.ts\(\d+,\d+\)/);
  });

  it("the same export reached two ways: the unused namespace import is reported", () => {
    expect(check).toMatch(/twice\.ts\(2,\d+\): error TS6133/);
    expect(check).not.toMatch(/twice\.ts\(1,/);
  });

  it("a tag on a namespace import has no effect and warns", () => {
    expect(check).toMatch(/ns\.ts\(1,\d+\): warning .*This @extension tag has no effect/);
    expect(check).not.toMatch(/ns\.ts\(\d+,\d+\): error/);
  });

  it("an opted-out file: the import is unused and the tag warns", () => {
    expect(check).toMatch(/optout\.ts\(3,\d+\): error TS6133/);
    expect(check).toMatch(/optout\.ts\(2,\d+\): warning .*This @extension tag has no effect/);
  });
});

describe.skipIf(!hasBuild)("PEP-064 Wave 2: an @extension tag with no effect warns", () => {
  let dir: string;
  beforeAll(() => {
    dir = makeProject({
      "src/logger.ts":
        LOGGER + `export function shout(s: string): string { return s.toUpperCase(); }\n`,
      // A function import needs no tag; an object called directly uses none.
      "src/c.ts": `/** @extension */
import { shout } from "./logger.js";
/** @extension */
import { log } from "./logger.js";
console.log("hi".shout(), log.info("direct"));
`,
    });
    dirs.push(dir);
  });

  it("check warns on each tag, at the tag, and exits 0", () => {
    const c = cli(dir, "check");
    expect(c.status, c.output).toBe(0);
    expect(c.output).toMatch(/c\.ts\(1,\d+\): warning .*This @extension tag has no effect/);
    expect(c.output).toMatch(/c\.ts\(3,\d+\): warning .*This @extension tag has no effect/);
  });
});

describe.skipIf(!hasBuild)("a union instance serves a receiver narrowed to a member", () => {
  let dir: string;
  beforeAll(() => {
    dir = makeProject({
      "src/shapes.ts": `/** @typeclass */
export interface Describe<A> { describe(a: A): string }
export interface Circle { kind: "circle"; r: number }
export interface Square { kind: "square"; s: number }
export type Shape = Circle | Square;
/** @impl Describe<Shape> */
export const describeShape: Describe<Shape> = {
  describe: (s) => (s.kind === "circle" ? \`circle \${s.r}\` : \`square \${s.s}\`),
};
`,
      "src/u1.ts": `import { describeShape, type Shape } from "./shapes.js";
const t: Shape = { kind: "circle", r: 2 } as Shape;
console.log(t.describe());
if (t.kind === "circle") console.log(t.describe());
`,
    });
    dirs.push(dir);
  });

  it("check passes, and the build rewrites both calls and runs", () => {
    const c = cli(dir, "check");
    expect(c.output).not.toMatch(/error TS/);
    expect(c.status, c.output).toBe(0);
    const b = cli(dir, "build");
    expect(b.status, b.output).toBe(0);
    const out = fs.readFileSync(path.join(dir, "out", "u1.js"), "utf-8");
    expect(out).not.toMatch(/t\.describe\(/);
    const r = run(dir, "u1.js");
    expect(r.status, r.output).toBe(0);
    expect(r.output).toBe("circle 2\ncircle 2\n");
  });
});

const RATIONALS = `import "@typesugar/std/syntax/numeric/ops";
import { rational, rationalToString } from "@typesugar/math";
const a = rational(1n, 2n);
const b = rational(1n, 3n);
`;

describe.skipIf(!hasBuild)("OperatorOverload: the rewrite's own decision", () => {
  let dir: string;
  beforeAll(() => {
    dir = makeProject({
      // A const bound to a rewritten operator, as the LEFT operand (TS2365).
      "src/k3.ts": `${RATIONALS}
const p = a * b;
console.log(rationalToString(p + a));
console.log(rationalToString(p * a));
console.log(rationalToString(a + p));
const q = p;
console.log(rationalToString(q + b));
`,
      // A narrowed operand of a union instance: the rewrite tries the
      // operands' declared type (Shape).
      "src/narrow.ts": `/** @typeclass */
export interface Measure<A> {
  /** @op < */ smaller(a: A, b: A): boolean;
  /** @op * */ times(a: A, b: A): number;
  /** @op === */ same(a: A, b: A): boolean;
}
interface C { kind: "c"; r: number }
interface S { kind: "s"; s: number }
type Shape = C | S;
const size = (x: Shape): number => (x.kind === "c" ? x.r : x.s);
/** @impl Measure<Shape> */
export const measureShape: Measure<Shape> = {
  smaller: (a, b) => size(a) < size(b),
  times: (a, b) => size(a) * size(b),
  same: (a, b) => size(a) === size(b),
};
const s: Shape = { kind: "c", r: 1 };
const t: Shape = { kind: "c", r: 2 };
const u: Shape = { kind: "s", s: 1 };
// To TypeScript a C and an S have no overlap (TS2367); the instance says if they are the same.
console.log(s < t, s * t, s === u, t === u);
`,
    });
    dirs.push(dir);
  });

  it("check passes, and the build runs with the instance's results", () => {
    const c = cli(dir, "check");
    expect(c.output).not.toMatch(/error TS/);
    expect(c.status, c.output).toBe(0);
    const b = cli(dir, "build");
    expect(b.status, b.output).toBe(0);
    expect(fs.readFileSync(path.join(dir, "out", "k3.js"), "utf-8")).not.toMatch(/p \+ a|q \+ b/);
    const k3 = run(dir, "k3.js");
    expect(k3.status, k3.output).toBe(0);
    expect(k3.output).toBe("2/3\n1/12\n2/3\n1/2\n");
    const narrow = run(dir, "narrow.js");
    expect(narrow.status, narrow.output).toBe(0);
    expect(narrow.output).toBe("true 2 true false\n");
  });
});

describe.skipIf(!hasBuild)("expression-position comprehensions in typesugar check / build", () => {
  // The CLI built its own program with only the HKT preprocessing, never the
  // pipeline's expression-comprehension rewrite: `build` emitted
  // `export const f = (id) => let, { user }; ...`, and `check` reported the
  // broken parse (TS1005, TS1128). TypeScript then still reported the
  // comprehension's own bodies (`a << e`, the labels), as for a
  // statement-position one, until the ComprehensionBlock rule.
  let dir: string;
  beforeAll(() => {
    dir = makeProject({
      "src/comp.ts": `import "@typesugar/std/syntax/do";
const fetchUser = (id: number) => Promise.resolve({ id, name: "u" + id });
const fetchAge = (_n: string) => Promise.resolve(40);

export const describe = (id: number) =>
  seq: {
    user << fetchUser(id);
    age << fetchAge(user.name);
  }
  yield: \`\${user.name} is \${age}\`;

export const both =
  seq: {
    a << Promise.resolve(1);
    b << Promise.resolve(2);
  }
  yield: a + b;

async function main() {
  console.log(await describe(7), await both);
}
main();
`,
    });
    dirs.push(dir);
  });

  it("check passes: no parse errors, nothing on the comprehension syntax or the preprocessor's tags", () => {
    const r = cli(dir, "check");
    expect(r.output).not.toMatch(/error TS/);
    expect(r.status, r.output).toBe(0);
  });

  it("build exits 0 and emits code that runs", () => {
    const b = cli(dir, "build");
    expect(b.status, b.output).toBe(0);
    const out = fs.readFileSync(path.join(dir, "out", "comp.js"), "utf-8");
    expect(out).not.toMatch(/=> let,|= let,|__labelvalue/);
    const r = run(dir, "comp.js");
    expect(r.status, r.output).toBe(0);
    expect(r.output).toBe("u7 is 40 3\n");
  });
});

describe.skipIf(!hasBuild)("stored comprehensions in typesugar check / build", () => {
  // Before expansion a variable that holds a comprehension is `any`: `check`
  // and `build` reported TS7031 on `all.then(({ a }) => ...)`, and `got << all`
  // was left unexpanded ("Could not infer type constructor", then TS1214).
  let ok: string;
  let bad: string;
  let names: string;
  let reassigned: string;
  beforeAll(() => {
    ok = makeProject({
      "src/lib.ts": `import "@typesugar/std/syntax/do";
const one = Promise.resolve(1);
const items = Promise.resolve([{ n: 1 }, { n: 2 }]);

export const shared = seq: { a << one; } yield: ({ a });
export const load = (id: number) => seq: { a << Promise.resolve(id); } yield: ({ a });

export async function callbacks(): Promise<number[]> {
  const all = par: { a << items; b << one; } yield: ({ a, b });
  const { a } = await all;
  const fromName = a.map((x) => x.n);
  const fromCall = await load(5).then(({ a }) => a + 1);
  const fromBlock = await (seq: { q << items; } yield: { q }).then((q) => q.map((y) => y.n));
  return [...fromName, fromCall, ...fromBlock, await all.then(({ b }) => b)];
}

export async function chained(): Promise<number> {
  const all = par: { a << one; b << one; } yield: a + b;
  const again = all;
  const more = seq: { got << again; } yield: got + 1;
  const both = par: { m << more; n << all; } yield: m * 10 + n;
  return both;
}

const twice = seq: { i << [1, 2]; } yield: i * 2;
export const nested = seq: { j << twice; k << [j, 0]; } yield: j + k;
`,
      // The comprehension is in another file; this one has no label syntax.
      "src/uses.ts": `import { shared } from "./lib.js";
export const plusOne = shared.then(({ a }) => a + 1);
`,
      "src/main.ts": `import "@typesugar/std/syntax/do";
import { callbacks, chained, nested, shared } from "./lib.js";
import { plusOne } from "./uses.js";
const bound = seq: { s << shared; } yield: s.a;
console.log(
  JSON.stringify([await callbacks(), await chained(), nested, await plusOne, await bound])
);
`,
    });
    bad = makeProject({
      "src/bad.ts": `import "@typesugar/std/syntax/do";
const one = Promise.resolve(1);
declare const free: any;
export async function f() {
  const all = par: { a << one; b << one; } yield: ({ a, b });
  await all.then(({ a, c }) => a + c);
  await all.then(({ a }) => a.nope);
  free.go((p) => p);
  return (z) => z;
}
export const shared = seq: { a << one; } yield: ({ a });
export const n: Promise<string> = shared.then(({ a }) => a + 1);
export function g(): Promise<string> { return shared.then(({ a }) => a + 1); }
export const member = (await shared.then(({ a }) => ({ a }))).nope;
let s = "x";
s = await shared.then(({ a }) => a + 1);
export const same = "x" === (await shared.then(({ a }) => a + 1));
export const sat = (await shared.then(({ a }) => a + 1)) satisfies string;
/** @extension */
export const twice = (n: number): number => n * 2;
shared.then(({ a }) => a.twice());
`,
      // No macros here: the file's own text is what is checked.
      "src/plain.ts": `import { shared } from "./bad.js";
export const wrong = shared.then(({ zzz }) => zzz);
`,
    });
    // Where the instance does NOT come from a comprehension the name once held.
    names = makeProject({
      "src/names.ts": `import "@typesugar/std/syntax/do";
export function pairs(v: number[] | Promise<number>) {
  const c = v;
  if (!Array.isArray(c)) return undefined;
  return seq: { x << c; y << [10]; } yield: x + y;
}
const xs = seq: { p << Promise.resolve(1); } yield: p;
export const inner = seq: {
  xs << [[1, 2], [3]];
  n << (xs.length > 0 ? xs : []);
} yield: n;
// A local const with the name of a bound one is the local one.
export const local = seq: {
  ys << [1, 2];
  n << [ys].map((v) => {
    const ys = seq: { q << [v, v]; } yield: q;
    return seq: { y << ys; } yield: y;
  });
} yield: n;
console.log(JSON.stringify([pairs([1, 2]), inner, local, await xs]));
`,
    });
    reassigned = makeProject({
      "src/re.ts": `import "@typesugar/std/syntax/do";
let q = seq: { a << Promise.resolve(1); } yield: a;
q = [7, 8];
export const r = seq: { x << q; } yield: x * 2;
`,
      // The checker finds the Promise under the name the outer block binds.
      "src/bound.ts": `import "@typesugar/std/syntax/do";
const xs = Promise.resolve(1);
export const r = seq: { xs << [[1, 2], [3]]; n << (seq: { y << xs; } yield: y); } yield: n;
export const typed = seq: {
  ys << [[1, 2], [3]];
  n << (seq: { y << (ys as number[]); } yield: y);
} yield: n;
`,
    });
    dirs.push(ok, bad, names, reassigned);
  });

  it("check passes", () => {
    const r = cli(ok, "check");
    expect(r.output).not.toMatch(/error TS/);
    expect(r.status, r.output).toBe(0);
  });

  it("build exits 0 and emits code that runs", () => {
    const b = cli(ok, "build");
    expect(b.status, b.output).toBe(0);
    const r = run(ok, "main.js");
    expect(r.status, r.output).toBe(0);
    expect(r.output).toBe("[[1,2,6,1,2,1],32,[4,2,8,4],2,1]\n");
  });

  it("a wrong name in the callback, and any other implicit any, is reported", () => {
    const r = cli(bad, "check");
    expect(r.status, r.output).not.toBe(0);
    const errors = [...r.output.matchAll(/(\w+)\.ts\((\d+),\d+\): error (TS\d+)/g)];
    expect(errors.map((e) => `${e[1]}:${e[2]} ${e[3]}`).sort(), r.output).toEqual([
      "bad:12 TS2322",
      "bad:13 TS2322",
      "bad:14 TS2339",
      "bad:16 TS2322",
      "bad:17 TS2367",
      "bad:18 TS1360",
      "bad:21 TS2339",
      "bad:6 TS2339",
      "bad:7 TS2339",
      "bad:8 TS7006",
      "bad:9 TS7006",
      "plain:2 TS2339",
    ]);
  });

  it("a narrowed alias and a bound name keep their own type's instance", () => {
    const b = cli(names, "build");
    expect(b.status, b.output).toBe(0);
    const r = run(names, "names.js");
    expect(r.output).toBe("[[11,12],[1,2,3],[[1,1],[2,2]],1]\n");
  });

  it("a reassigned variable is not taken to hold its first comprehension", () => {
    const r = cli(reassigned, "check");
    expect(r.status, r.output).not.toBe(0);
    expect(r.output).toMatch(/re\.ts\(4,\d+\): .*'q' is not known here.*`const`/);
    // Nor is a name an enclosing comprehension binds the outer variable.
    expect(r.output).toMatch(/bound\.ts\(3,\d+\): .*'xs' is not known here/);
    expect(r.output).not.toMatch(/bound\.ts\([4-9]/);
  });
});

describe.skipIf(!hasBuild)("statement-position comprehensions in typesugar check / build", () => {
  // `typesugar check` reported TypeScript's view of every comprehension's
  // own syntax -- TS1214 on the `let`/`yield` labels, TS2304 on the bound
  // names, TS2363 on each `a << e` -- and `typesugar build` exited 1 although
  // its output was right; the language service checks the expansion, so the
  // IDE showed none of it. Real errors in a step must still be reported.
  let dir: string;
  beforeAll(() => {
    dir = makeProject({
      "src/ok.ts": `import "@typesugar/std/syntax/do";
const fetchUser = (id: number) => Promise.resolve({ id, name: "u" + id });
const fetchAge = (_n: string) => Promise.resolve(40);
const fallback = () => Promise.resolve(0);

async function main() {
  const out: string[] = [];
  seq: {
    user << fetchUser(7);
    age << fetchAge(user.name) || fallback();
    label = \`\${user.name}:\${age}\`;
    par: {
      a << fetchAge(label);
      b << fetchAge(user.name);
    }
  }
  yield: (out.push(\`\${label} \${a + b}\`));
  const r = par: { x << fetchUser(1); y << fetchUser(2); } yield: x.name + y.name;
  const names = await r;
  await new Promise((done) => setTimeout(done, 0));
  console.log(out, names);
}
main();
`,
      "src/bad.ts": `import "@typesugar/std/syntax/do";
const fetchUser = (id: number) => Promise.resolve({ id, name: "u" + id });
const fetchAge = (_n: string) => Promise.resolve(40);

export async function f() {
  seq: {
    user << fetchUsr(7);
    age << fetchAge(42);
    posts << fetchAge(usr.name);
  }
  yield: ({ user, age, posts, nope });
}
`,
    });
    dirs.push(dir);
  });

  it("check: nothing on ok.ts; bad.ts's real errors only, at the lines as written", () => {
    const r = cli(dir, "check");
    expect(r.output).not.toMatch(/ok\.ts\(\d+,\d+\): error/);
    const errors = [...r.output.matchAll(/bad\.ts\((\d+),(\d+)\): error TS(\d+)/g)].map(
      (m) => `${m[1]}:${m[2]} TS${m[3]}`
    );
    // fetchUsr (unknown name), 42 (not a string), usr (not bound), nope; and
    // the macro's own error on the bind it can't type (fetchUsr).
    expect(errors).toEqual([
      "7:13 TS2552",
      "8:21 TS2345",
      "9:23 TS2304",
      "11:31 TS18004",
      "7:13 TS9999",
    ]);
  });

  it("build exits 0 for ok.ts alone, and its output runs", () => {
    fs.rmSync(path.join(dir, "src", "bad.ts"));
    const b = cli(dir, "build");
    expect(b.status, b.output).toBe(0);
    const r = run(dir, "ok.js");
    expect(r.status, r.output).toBe(0);
    expect(r.output).toBe("[ 'u7:40 80' ] u1u2\n");
  });
});

describe.skipIf(!hasBuild)(
  "plain check / build type-check the expansion where the source check is blind",
  () => {
    // Checked as written, a comprehension's bound names are undeclared (the
    // ComprehensionBlock rule hides that), so `user.nme` was never checked:
    // only `--strict` reported it, at its position in the expanded text.
    let dir: string;
    beforeAll(() => {
      dir = makeProject({
        "src/comp.ts": `import "@typesugar/std/syntax/do";
const fetchUser = (id: number) => Promise.resolve({ id, name: "u" + id });
const fetchAge = (_n: string) => Promise.resolve(40);

export const describe = (id: number) =>
  seq: {
    user << fetchUser(id);
    age << fetchAge(user.nme);
  }
  yield: \`\${user.name} is \${age}\`;

export async function inner(id: number) {
  const r =
    seq: {
      user << fetchUser(id);
      age << fetchAge(user.name);
    }
    yield: age + user.idd;
  return r;
}
`,
        // The names a `match:` case pattern binds, and `result` in `ensures:`.
        "src/sw.ts": `import "@typesugar/std/syntax/match";

type Shape =
  | { type: "Point"; coordinates: [number, number] }
  | { type: "Circle"; radius: number };

export function describe(s: Shape): string {
  match: switch (s) {
    case { type: "Point", coordinates: [x, y] }:
      return \`\${x.toFixd(1)},\${y}\`;
    case { type: "Circle", radius }:
      return \`r=\${radius}\`;
  }
}
`,
        // A match: case pattern name that also names an outer declaration
        // (the functions \`h\` and \`w\`): as written, the label was not
        // comparable to Shape (TS2678) and \`w * h\` was arithmetic on a
        // function (TS2363). Only \`w.toUpperCase()\` on the number is an error.
        "src/swclash.ts": `import "@typesugar/std/syntax/match";

type Shape = { kind: "circle"; r: number } | { kind: "rect"; w: number; h: number };

export function h(s: Shape): number {
  match: switch (s) {
    case { kind: "rect", w, h }:
      return w * h;
    case { kind: "circle", r }:
      return r;
  }
}

export function w(s: Shape): string {
  match: switch (s) {
    case { kind: "rect", w }:
      return w.toUpperCase();
    case { kind: "circle" }:
      return "c";
  }
}
`,
        // Guards (PEP-065): as written, a guarded label is \`{ ... } && cond\`
        // compared with the scrutinee (TS2872, TS2678, TS2367) and its names
        // are undeclared (TS18004, TS2304). The expansion reads the names from
        // the scrutinee, so only \`w.length\` on a number is an error.
        "src/swguard.ts": `import "@typesugar/std/syntax/match";

type Shape = { kind: "circle"; r: number } | { kind: "rect"; w: number; h: number };

export function f(s: Shape): string {
  match: switch (s) {
    case { kind: "rect", w, h } && w === h:
      return "square";
    case { kind: "rect", w } && w.length > 0:
      return "long";
    case { kind: "rect" }:
      return "rect";
    case _ && s.kind === "circle" && s.r > 9:
      return "big";
    case { kind: "circle", r }:
      return "c" + r;
  }
}
`,
        // Nested tests and type tests (PEP-065 Wave 3): the expansion's tests
        // narrow what the case then reads (\`t.inner\` after \`t.inner?.tag ===
        // "x"\`, \`v\` after \`typeof v === "string"\`), so only the misspelt
        // \`getFullYar\` is an error.
        "src/swtests.ts": `import "@typesugar/std/syntax/match";

type T = { kind: "a"; inner?: { tag: "x" | "y"; n: number } } | { kind: "b" };

export function f(t: T): number {
  match: switch (t) {
    case { kind: "a", inner: { tag: "x", n } }:
      return n;
    case { kind: "a" }:
      return 0;
    case { kind: "b" }:
      return 1;
  }
}

export function g(v: string | Date): number {
  match: switch (v) {
    case String(s):
      return s.length;
    case Date(d):
      return d.getFullYar();
    default:
      return 0;
  }
}

export function h(w: string): number {
  match: switch (w) {
    case /^a/:
      return 1;
    default:
      return 0;
  }
}
`,
        "src/con.ts": `import "@typesugar/contracts/syntax";

export function half(n: number): { value: number } {
  requires: { n >= 0; }
  ensures: { result.valu >= 0; }
  return { value: n / 2 };
}
`,
        // A fluent match() chain's pattern names (the MacroCallChain rule
        // hides their TS2304/TS18004), so `r.toUpperCase()` on a number was
        // unchecked as written, and threw at run time.
        "src/fluent.ts": `import { match } from "@typesugar/std";

type Shape =
  | { kind: "circle"; r: number }
  | { kind: "rect"; w: number; h: number }
  | { kind: "tri"; b: number; h: number };

export function label(s: Shape): string {
  return match(s)
    .case({ kind: "circle", r }).then(r.toUpperCase())
    .case({ kind: "rect", w, h }).then(\`\${w}x\${h}\`)
    .case({ kind: "tri", b, h }).then(\`tri \${b}\`);
}
`,
        // A pattern name that also names an outer declaration (the function
        // \`len\` itself): as written, \`len + 1\` was checked against the
        // function's type (TS2365). The arm's binding is a number, so only
        // \`len.toUpperCase()\` is an error, reported by the expanded check.
        "src/shadow.ts": `import { match } from "@typesugar/std";

type Seg = { kind: "dot" } | { kind: "line"; len: number };

export function len(s: Seg): number {
  return match(s).case({ kind: "dot" }).then(0).case({ kind: "line", len }).then(len + 1);
}

export function bad(s: Seg): string {
  return match(s).case({ kind: "dot" }).then("").case({ kind: "line", len }).then(len.toUpperCase());
}
`,
        // Valid code: no new errors. A fluent match() on a value TypeScript
        // has narrowed (by assignment, or by control flow) reads it at its
        // declared type, so the expansion's switch has no arm TypeScript
        // calls unreachable (TS2678) and no field narrowed to unknown.
        "src/ok.ts": `import "@typesugar/std/syntax/do";
import { match } from "@typesugar/std";

type Shape = { kind: "circle"; radius: number } | { kind: "square"; side: number };
const circle: Shape = { kind: "circle", radius: 5 };
export const area = match(circle)
  .case({ kind: "circle", radius }).then(radius * 2)
  .case({ kind: "square", side }).then(side ** 2);

export function notSquare(s: Shape): number {
  if (s.kind === "square") return 0;
  return match(s)
    .case({ kind: "circle", radius }).then(radius)
    .case({ kind: "square", side }).then(side ** 2);
}

export const total = (n: number) =>
  seq: {
    a << Promise.resolve(n);
  }
  yield: a + 1;
`,
        // The declared type comes from a module this file doesn't import it from.
        "src/shapes.ts": `export type Shape2 = { kind: "dot" } | { kind: "line"; len: number };
export const makeShape = (n: number): Shape2 => (n > 0 ? { kind: "line", len: n } : { kind: "dot" });
`,
        "src/far.ts": `import { match } from "@typesugar/std";
import { makeShape } from "./shapes.js";

export function lengthOf(n: number): number {
  const s = makeShape(n);
  if (s.kind === "dot") return 0;
  return match(s)
    .case({ kind: "dot" }).then(0)
    .case({ kind: "line", len }).then(len + 1);
}
`,
      });
      dirs.push(dir);
    });

    const expected = [
      "comp.ts(8,26): error TS2551: Property 'nme' does not exist on type '{ id: number; name: string; }'. Did you mean 'name'?",
      "comp.ts(18,23): error TS2339: Property 'idd' does not exist on type '{ id: number; name: string; }'.",
    ];

    for (const command of ["check", "build"] as const) {
      it(`${command} reports the errors in the comprehension, at the lines as written`, () => {
        const r = cli(dir, command);
        expect(r.status, r.output).toBe(1);
        const errors = [...r.output.matchAll(/(comp\.ts\(\d+,\d+\): error .*)/g)].map((m) => m[1]);
        expect(errors).toEqual(expected);
        expect(r.output).not.toMatch(/ok\.ts\(\d+,\d+\): error/);
        expect(r.output).not.toMatch(/(far|shapes)\.ts\(\d+,\d+\): error/);
        const fluent = [...r.output.matchAll(/(fluent\.ts\(\d+,\d+\): error .*)/g)].map(
          (m) => m[1]
        );
        expect(fluent).toEqual([
          "fluent.ts(10,41): error TS2339: Property 'toUpperCase' does not exist on type 'number'.",
        ]);
        const shadow = [...r.output.matchAll(/(shadow\.ts\(\d+,\d+\): error .*)/g)].map(
          (m) => m[1]
        );
        expect(shadow).toEqual([
          "shadow.ts(10,87): error TS2339: Property 'toUpperCase' does not exist on type 'number'.",
        ]);
        const swtests = [...r.output.matchAll(/(swtests\.ts\(\d+,\d+\): error .*)/g)].map(
          (m) => m[1]
        );
        expect(swtests).toEqual([
          "swtests.ts(21,16): error TS2551: Property 'getFullYar' does not exist on type 'Date'. Did you mean 'getFullYear'?",
        ]);
        const swguard = [...r.output.matchAll(/(swguard\.ts\(\d+,\d+\): error .*)/g)].map(
          (m) => m[1]
        );
        expect(swguard).toEqual([
          "swguard.ts(9,35): error TS2339: Property 'length' does not exist on type 'number'.",
        ]);
        const swclash = [...r.output.matchAll(/(swclash\.ts\(\d+,\d+\): error .*)/g)].map(
          (m) => m[1]
        );
        expect(swclash).toEqual([
          "swclash.ts(17,16): error TS2339: Property 'toUpperCase' does not exist on type 'number'.",
        ]);
        expect(r.output).toContain(
          "sw.ts(10,19): error TS2551: Property 'toFixd' does not exist on type 'number'. Did you mean 'toFixed'?"
        );
        expect(r.output).toContain(
          "con.ts(5,21): error TS2551: Property 'valu' does not exist on type '{ value: number; }'. Did you mean 'value'?"
        );
      });
    }
  }
);

// Review 9: a fluent match() arm's result that uses a pattern name shadowing
// an outer declaration (DOM's `name: void`, a local function `len`) is typed,
// as written, from that declaration, so the chain's source-level type was
// wrong and the assignment of the whole chain failed (TS2322 at `return`, at
// `const v: number[]`) in code that is valid and runs. The chain is a blind
// spot: the source error is hidden and the expanded check decides, which also
// catches a real type error in the chain's result (before, an arm result
// built from pattern names was `any` as written, and nothing checked it).
describe.skipIf(!hasBuild)("a fluent match()'s result type, with pattern names", () => {
  let dir: string;
  beforeAll(() => {
    dir = makeProject({
      "src/dom.ts": `import { match } from "@typesugar/std";
type U = { kind: "user"; name: string } | { kind: "anon" };
export function label(u: U): string {
  return match(u).case({ kind: "user", name }).then(name).case({ kind: "anon" }).then("anon");
}
const len = (s: string) => s.length;
export function f(u: { kind: "a"; len: number } | { kind: "b" }): number {
  return match(u).case({ kind: "a", len }).then(len).case({ kind: "b" }).then(0);
}
export const v: number[] = [1].map((x) => match({ kind: "a" as const, len: x }).case({ kind: "a", len }).then(len).else(0));
console.log(label({ kind: "user", name: "bo" }), f({ kind: "a", len: 3 }), len("x"), v);
`,
      "src/real.ts": `import { match } from "@typesugar/std";
type U = { kind: "user"; name: string } | { kind: "anon" };
export function h(u: U): number {
  return match(u).case({ kind: "user", name }).then(name).case({ kind: "anon" }).then(0);
}
export function g(u: U): number {
  return match(u).case({ kind: "user", name: nm }).then(nm).case({ kind: "anon" }).then(0);
}
export const w: number[] = [1].map((x) => match({ kind: "a" as const, s: "q" + x }).case({ kind: "a", s }).then(s).else(0));
export function k(u: U): string {
  return match(u).case({ kind: "user", name: n }).then(1).else(2);
}
`,
    });
    dirs.push(dir);
  });

  for (const command of ["check", "build"] as const) {
    it(`${command}: valid code is clean, and a wrong result type is reported where it is assigned`, () => {
      const r = cli(dir, command);
      expect(r.output).not.toMatch(/dom\.ts\(\d+,\d+\): error/);
      const real = [...r.output.matchAll(/(real\.ts\(\d+,\d+\): error TS\d+)/g)]
        .map((m) => m[1])
        .sort();
      // Sorted as text. real.ts(11,3) has no pattern name in the result: the
      // source check's own error, reported once.
      expect(real).toEqual([
        "real.ts(11,3): error TS2322",
        "real.ts(4,3): error TS2322",
        "real.ts(7,3): error TS2322",
        "real.ts(9,14): error TS2322",
      ]);
      if (command === "build") {
        expect(run(dir, "dom.js").output.trim()).toBe("bo 3 1 [ 1 ]");
      }
    });
  }
});

// "Cannot find name 'radius'. Did you mean 'radii'?" (TS2552) is the same
// error as TS2304, worded by what else is in scope. It was reported on names
// that the expansion declares. Not in the check corpus: TypeScript suggests a
// spelling only for the first ten unknown names of a program.
describe.skipIf(!hasBuild)(
  "a name the expansion declares: with a similar name in scope, and used as a type",
  () => {
    let dir: string;
    beforeAll(() => {
      dir = makeProject({
        "src/chain.ts": `import { match } from "@typesugar/std";
type Shape = { kind: "circle"; radius: number } | { kind: "square"; side: number };
const radiuss = [1, 2];
export const size = (s: Shape): number =>
  match(s).case({ kind: "circle", radius }).then(radius * radiuss.length).case({ kind: "square", side }).then(side);
console.log(size({ kind: "circle", radius: 3 }));
`,
        "src/switch.ts": `import "@typesugar/std/syntax/match";
type Shape = { kind: "circle"; radius: number } | { kind: "square"; side: number };
const radiuss = [1, 2];
export function size(s: Shape): number {
  match: switch (s) {
    case { kind: "circle", radius }:
      return radius * radiuss.length;
    case { kind: "square", side }:
      return side;
  }
}
console.log(size({ kind: "circle", radius: 3 }));
`,
        "src/contract.ts": `import "@typesugar/contracts/syntax";
const results = [1, 2];
export function next(n: number): number {
  ensures: { result > n; }
  return n + results.length;
}
console.log(next(4));
`,
        "src/derived.ts": `import type { Destructure } from "@typesugar/std";
const Circles = [1, 2];
/** @derive(Destructure) */
export type Shape = { kind: "circle"; r: number } | { kind: "square"; side: number };
export const c = Circle(Circles.length);
console.log(c.kind);
`,
      });
      dirs.push(dir);
      // A program of its own, for the suggestions the first one uses up.
      wrong = makeProject({
        "src/wrong.ts": `import "@typesugar/std/syntax/match";
import "@typesugar/contracts/syntax";
type Shape = { kind: "circle"; radius: number } | { kind: "square"; side: number };
const radiuss = [1, 2];
const results = [1, 2];
export function size(s: Shape): number {
  requires: { result > 0; }
  match: switch (s) {
    case { kind: "circle" }:
      return radius;
    case { kind: "square", side }:
      return side + radiuss.length + results.length;
  }
}
`,
      });
      // A derived constructor is a value, not a type.
      asType = makeProject({
        "src/type.ts": `import type { Destructure } from "@typesugar/std";
interface Circled { z: 1 }
/** @derive(Destructure) */
export type Shape = { kind: "circle"; r: number } | { kind: "square"; side: number };
export function area(c: Circle): number { return c.r; }
export class Box implements Square {}
export const size = (c: Circled) => c.z;
`,
      });
      dirs.push(wrong, asType);
    });
    let wrong: string;
    let asType: string;

    it("a constructor used as a type is reported", () => {
      const { output } = cli(asType, "check");
      const reported = [...output.matchAll(/type\.ts(\(\d+,\d+\): error TS\d+)/g)].map((m) => m[1]);
      expect(reported, output).toEqual(["(5,25): error TS2749", "(6,29): error TS2749"]);
    });

    it("valid code is clean in check and build, and runs", () => {
      expect(cli(dir, "check").output).not.toMatch(/error TS/);
      expect(cli(dir, "build").output).not.toMatch(/error TS/);
      const printed = ["chain.js", "switch.js", "contract.js", "derived.js"].map((f) =>
        run(dir, f).output.trim()
      );
      expect(printed).toEqual(["6", "6", "6", "circle"]);
    });

    it("a name that nothing declares is still reported", () => {
      const { output } = cli(wrong, "check");
      const reported = [...output.matchAll(/wrong\.ts(\(\d+,\d+\): error TS\d+)/g)].map(
        (m) => m[1]
      );
      expect(reported.sort()).toEqual(["(10,14): error TS2552", "(7,15): error TS2552"]);
    });
  }
);

// What a `?.` before a call that is rewritten means is tested in transformer-core
// (optional-chain.test.ts). Here: the commands agree, also where TypeScript
// writes `?.` itself for an older target.
describe.skipIf(!hasBuild).each(["ES2022", "ES2019", "ES2015"])(
  "a rewritten call after a ?., for %s",
  (target) => {
    let dir: string;
    beforeAll(() => {
      dir = makeProject(
        {
          "src/people.ts": `export interface User { readonly name: string; readonly boss?: User }
export const calls: string[] = [];
export function find(name: string): User | undefined {
  calls.push("find " + name);
  return name ? { name, boss: { name: "Bo" } } : undefined;
}
export function label(self: User, mark = "!"): string { return self.name + mark; }
export function chief(self: User): User | undefined { return self.boss; }
export function marks(): string { calls.push("marks"); return "?"; }
`,
          "src/main.ts": `import { calls, find, marks, type User } from "./people.js";
/** @extension */
import { label, chief } from "./people.js";
/** @extension */
import * as People from "./people.js";
import { Some, None, type Option } from "@typesugar/fp";
export const found = find("Ann")?.label(marks()).length;
export const missing = find("")?.label(marks()).length;
export const up = (u?: User) => u?.chief()?.chief()?.label() ?? u?.boss?.label().trim();
export class Named { first = find("Cy")?.boss?.label(); }
export const upper = (o?: Option<string>) => o?.map((s) => s.toUpperCase()).getOrElse(() => "none");
const seen = [found, missing, up(find("Di")), up(), new Named().first, upper(Some("a")), upper(None), upper()];
console.log(JSON.stringify([seen.map(String), calls]));
`,
        },
        { target, declaration: true, noUnusedLocals: true }
      );
      dirs.push(dir);
    });

    it("check and check --strict pass, and the build runs", () => {
      for (const args of [[], ["--strict"]]) {
        const { status, output } = cli(dir, "check", ...args);
        expect(output).toContain("People");
        expect(output.match(/error TS\d+/g), output).toHaveLength(1);
        expect(status).toBe(1);
      }
      cli(dir, "build");
      const { output } = run(dir, "main.js");
      expect(JSON.parse(output)).toEqual([
        ["4", "undefined", "Bo!", "undefined", "Bo!", "A", "none", "undefined"],
        ["find Ann", "marks", "find ", "find Di", "find Cy"],
      ]);
    });

    it("the declarations say that the result may be missing", () => {
      const dts = fs.readFileSync(path.join(dir, "out", "main.d.ts"), "utf-8");
      expect(dts).toContain("found: number | undefined");
      expect(dts).toContain("(u?: User) => string | undefined");
      expect(dts).toContain("first: string | undefined");
      expect(dts).toContain("(o?: Option<string>) => string | undefined");
    });
  }
);

describe.skipIf(!hasBuild)("an error in a chain with a rewritten call", () => {
  it("is where TypeScript has it for a method", () => {
    const dir = makeProject({
      "src/main.ts": `interface User { readonly name: string; readonly boss?: User }
/** @extension */
function label(self: User): string { return self.name + "!"; }
/** @extension */
function chief(self: User): User | undefined { return self.boss; }
/** @extension */
function tag(self: User, name: string, n: number): string;
/** @extension */
function tag(self: User, n: number, name: string): string;
function tag(self: User, ...args: unknown[]): string { return label(self) + args; }
export const awaited = async (u?: User) => (await u)?.label().length + 1;
export const found = (us: User[]) => us.find((u) => u.name)?.label().length + 1;
export const further = (u?: User) => u?.chief()?.label().length + 1;
export const tagged = (u?: User) => u?.tag("a", "b");
export const written = (us: User[]) => us.find((u) => u.name)?.tag("a", "b");
`,
    });
    dirs.push(dir);
    const { output } = cli(dir, "check", "--strict");
    const places = [...output.matchAll(/\((\d+),(\d+)\): error (TS\d+)/g)].map((m) => m.slice(1));
    expect(places).toEqual([
      ["11", "44", "TS2532"],
      ["12", "38", "TS2532"],
      ["13", "38", "TS2532"],
      ["14", "40", "TS2769"],
      ["15", "64", "TS2769"],
    ]);
  });
});
