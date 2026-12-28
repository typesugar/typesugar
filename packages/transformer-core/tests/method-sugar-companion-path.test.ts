/**
 * What `p.equals(q)` is rewritten to must run: the companion is named by the
 * path from its type's declaration (namespaces, renamed and default exports),
 * and the receiver is passed as a value.
 *
 * Every case is a folder of one on-disk program. The outputs are transpiled
 * and executed; `result` is each case's `main.ts` export.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { fileURLToPath } from "url";

import { transformCode } from "../src/transform.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const EQ = `import type { Eq } from "@typesugar/std";\nimport "@typesugar/std/syntax/eq";\n`;
const POINT = `/** @derive(Eq) */\nexport interface Point { x: number }\nexport const mk = (x: number): Point => ({ x });\n`;

const ARRAY_EQ = `${EQ}type Ids = number[];
  /** @impl Eq<Ids> */
  const eqIds: Eq<Ids> = {
    equals: (a, b) => a.length === b.length,
    notEquals: (a, b) => a.length !== b.length,
  };
  `;

const READ = `import type { Debug, Json } from "@typesugar/std";
  import "@typesugar/std/syntax/debug";
  import "@typesugar/std/syntax/json";
  `;
const USER = `/** @derive(Debug, Json) */
  export class User { constructor(public id: number) {} }
  `;

interface Case {
  files: Record<string, string>;
  /** Expected `result`; absent when the call must be reported instead. */
  result?: unknown;
  /** Parts of the one expected error. */
  error?: string[];
  /** Text the output keeps: the call must not be rewritten. */
  keeps?: string;
}

const cases: Record<string, Case> = {
  "an interface in a namespace": {
    files: {
      "main.ts": `${EQ}namespace Geo {\n${POINT}}
        export const result = [Geo.mk(1).equals(Geo.mk(1)), Geo.mk(1).equals(Geo.mk(2))];`,
    },
    result: [true, false],
  },
  "a type alias in a dotted namespace": {
    files: {
      "main.ts": `${EQ}namespace Geo.Flat {
          /** @derive(Eq) */
          export type Point = { x: number };
        }
        const p: Geo.Flat.Point = { x: 1 };
        export const result = p.equals({ x: 1 });`,
    },
    result: true,
  },
  "a call inside the namespace, to a type it does not export": {
    files: {
      "main.ts": `${EQ}namespace Geo {
          /** @derive(Eq) */
          interface Point { x: number }
          const p: Point = { x: 1 };
          export const same = p.equals({ x: 1 });
        }
        export const result = Geo.same;`,
    },
    result: true,
  },
  "a type its namespace does not export": {
    files: {
      "main.ts": `${EQ}namespace Geo {
          /** @derive(Eq) */
          interface Point { x: number }
          export const mk = (x: number): Point => ({ x });
        }
        export const result = Geo.mk(1).equals(Geo.mk(1));`,
    },
    error: ["No instance found for `Eq<Point>`", "Export Point from the namespace Geo"],
  },
  "a namespace of another module": {
    files: {
      "geo.ts": `${EQ}export namespace Geo {\n${POINT}}`,
      "main.ts": `${EQ}import { Geo } from "./geo";
        export const result = Geo.mk(1).equals(Geo.mk(1));`,
    },
    result: true,
  },
  "a namespace imported under another name": {
    files: {
      "geo.ts": `${EQ}namespace Geo {\n${POINT}}\nexport { Geo as Shapes };`,
      "main.ts": `${EQ}import { Shapes as S } from "./geo";
        export const result = S.mk(1).equals(S.mk(1));`,
    },
    result: true,
  },
  "a namespace the file does not import": {
    files: {
      "geo.ts": `${EQ}export namespace Geo.Flat {\n${POINT}}
        export const mk = Geo.Flat.mk;`,
      "main.ts": `${EQ}import { mk } from "./geo";
        export const result = [mk(1).equals(mk(1)), mk(1).equals(mk(2))];`,
    },
    result: [true, false],
  },
  "a type that the namespace of another module does not export": {
    files: {
      "geo.ts": `${EQ}export namespace Geo {\n${POINT.replace("export interface", "interface")}}`,
      "main.ts": `${EQ}import { Geo } from "./geo";
        export const result = Geo.mk(1).equals(Geo.mk(1));`,
    },
    error: ["this file can't import Point", "Export Point from the namespace Geo"],
  },
  "a default export": {
    files: {
      "point.ts": `${EQ}/** @derive(Eq) */
        export default class Point { constructor(public x: number) {} }`,
      "main.ts": `${EQ}import P from "./point";
        export const result = new P(1).equals(new P(1));`,
    },
    result: true,
  },
  "a default export the file does not import": {
    files: {
      "point.ts": `${EQ}/** @derive(Eq) */
        export default class Point { constructor(public x: number) {} }
        export const mk = (x: number) => new Point(x);`,
      "main.ts": `${EQ}import { mk } from "./point";
        export const result = mk(1).equals(mk(1));`,
    },
    result: true,
  },
  "a renamed export": {
    files: {
      "point.ts": `${EQ}/** @derive(Eq) */
        class Point { constructor(public x: number) {} }
        export const mk = (x: number) => new Point(x);
        export { Point as Pt };`,
      "main.ts": `${EQ}import { mk } from "./point";
        export const result = mk(1).equals(mk(1));`,
    },
    result: true,
  },
  "a barrel that renames": {
    files: {
      "point.ts": EQ + POINT,
      "index.ts": `export { Point as Pt, mk } from "./point";`,
      "main.ts": `${EQ}import { mk } from "./index";
        export const result = mk(1).equals(mk(1));`,
    },
    result: true,
  },
  "a barrel that exports only the type, beside the module itself": {
    files: {
      "point.ts": EQ + POINT,
      "index.ts": `export type { Point } from "./point";`,
      "main.ts": `${EQ}import type { Point } from "./index";
        import { mk } from "./point";
        const p: Point = mk(1);
        export const result = p.equals(mk(1));`,
    },
    result: true,
  },
  "a type its module does not export": {
    files: {
      "point.ts": EQ + POINT.replace("export interface", "interface"),
      "main.ts": `${EQ}import { mk } from "./point";
        export const result = mk(1).equals(mk(1));`,
    },
    error: [
      "No instance found for `Eq<Point>`",
      "this file can't import Point",
      "Export Point from its module",
    ],
  },
  "a type its module exports as a type only": {
    files: {
      "point.ts": `${EQ}${POINT.replace("export interface", "interface")}export type { Point };`,
      "main.ts": `${EQ}import { mk } from "./point";
        export const result = mk(1).equals(mk(1));`,
    },
    error: ["this file can't import Point", "and not as a type only"],
  },
  "a class under a second name": {
    files: {
      "main.ts": `${EQ}/** @derive(Eq) */
        class User { constructor(public x: number) {} }
        const U = User;
        export const result = [
          User.equals(new User(1), new User(1)),
          U.equals(new User(1), new User(1)),
          U.equals(new User(1), new User(2)),
        ];`,
    },
    result: [true, true, false],
  },
  "an instance for a class or an enum object itself": {
    files: {
      "main.ts": `${EQ}/** @typeclass */
        interface Members<A> { members(a: A): string }
        enum Color { Red = "r", Green = "g" }
        /** @impl Members<typeof Color> */
        const colorMembers: Members<typeof Color> = { members: (e) => Object.keys(e).join() };
        class User {
          static kind = "user";
          static own() { return this.members(); }
          constructor(public x: number) {}
        }
        /** @impl Members<typeof User> */
        const userMembers: Members<typeof User> = { members: (c) => c.kind };
        const members = (c: typeof User) => c.members();
        const getUser = () => User;
        export const result = [Color.members(), members(User), getUser().members(), User.own()];`,
    },
    result: ["Red,Green", "user", "user", "user"],
  },
  "a type of the same shape as a derived local one": {
    files: {
      "vec.ts": `${EQ}/** @derive(Eq) */
        export interface Vec { x: number }`,
      "lib.ts": `import type { Vec } from "./vec";
        export const mk = (x: number): Vec => ({ x });`,
      "main.ts": `${EQ}import { mk } from "./lib";
        /** @derive(Eq) */
        interface Point { x: number }
        export const result = mk(1).equals(mk(1));`,
    },
    result: true,
  },
  "a type derived below the call, of the same shape as one derived above it": {
    files: {
      "main.ts": `${EQ}/** @derive(Eq) */
        interface A { x: number }
        function mkB(x: number): B { return { x }; }
        export const result = mkB(1).equals(mkB(1));
        /** @derive(Eq) */
        interface B { x: number }`,
    },
    error: ["No instance found for `Eq<B>`", "Move the declaration of B above this use"],
  },
  "a barrel that exports only the type": {
    files: {
      "point.ts": EQ + POINT,
      "index.ts": `export type { Point } from "./point";\nexport { mk } from "./point";`,
      "main.ts": `${EQ}import { mk } from "./index";
        export const result = mk(1).equals(mk(1));`,
    },
    result: true,
  },
  "an interface that is the default export": {
    files: {
      "point.ts": `${EQ}/** @derive(Eq) */
        export default interface Point { x: number }
        export const mk = (x: number): Point => ({ x });`,
      "main.ts": `${EQ}import type P from "./point";
        import { mk } from "./point";
        const p: P = mk(1);
        export const result = [p.equals(mk(1)), p.equals(mk(2))];`,
    },
    result: [true, false],
  },
  "a default-exported interface behind a module that doesn't export it": {
    files: {
      "point.ts": `${EQ}/** @derive(Eq) */
        export default interface Point { x: number }
        export const mk = (x: number): Point => ({ x });`,
      "lib.ts": `export { mk, type default as P } from "./point";`,
      "main.ts": `${EQ}import { mk } from "./lib";
        export const result = mk(1).equals(mk(1));`,
    },
    result: true,
  },
  "a value read by a static call": {
    files: {
      "main.ts": `${READ}${USER}
        const p = User.fromJson({ id: 1 });
        export const result = p.debug();`,
    },
    result: "User { id: 1 }",
  },
  "a call on the result of a static call": {
    files: {
      "main.ts": `${READ}${USER}export const result = User.fromJson({ id: 1 }).debug();`,
    },
    result: "User { id: 1 }",
  },
  "a value read by a static call on an imported, renamed class": {
    files: {
      "user.ts": READ + USER,
      "main.ts": `${READ}import { User as Account } from "./user";
        const p = Account.fromJson({ id: 1 });
        export const result = [p.debug(), Account.fromJson({ id: 2 }).debug()];`,
    },
    result: ["User { id: 1 }", "User { id: 2 }"],
  },
  "a value read by a static call on a class under a second name, or on this": {
    files: {
      "main.ts": `${READ}/** @derive(Debug, Json) */
        class User {
          constructor(public id: number) {}
          static read(json: unknown) {
            const p = this.fromJson(json);
            return p.debug();
          }
        }
        const U = User;
        const p = U.fromJson({ id: 1 });
        export const result = [p.debug(), User.read({ id: 2 })];`,
    },
    result: ["User { id: 1 }", "User { id: 2 }"],
  },
  "a value read by a static call on an interface's namespace": {
    files: {
      "main.ts": `${READ}/** @derive(Debug, Json) */
        interface User { id: number }
        namespace User { export const none = 0; }
        const p = User.fromJson({ id: 1 });
        export const result = [p.debug(), User.fromJson({ id: 2 }).debug()];`,
    },
    result: ["User { id: 1 }", "User { id: 2 }"],
  },
  "the result of a method for the class itself": {
    files: {
      "main.ts": `/** @typeclass */
        interface Same<A> { same(a: A): A }
        /** @typeclass */
        interface Kind<A> { kindOf(a: A): string }
        class User { static label = "class"; }
        /** @impl Same<typeof User> */
        const sameUser: Same<typeof User> = { same: (c) => c };
        /** @impl Kind<typeof User> */
        const kindUser: Kind<typeof User> = { kindOf: (c) => c.label };
        const U = User;
        const c = U.same();
        export const result = c.kindOf();`,
    },
    result: "class",
  },
  "super as the receiver": {
    files: {
      "main.ts": `${EQ}/** @derive(Eq) */
        class Base { constructor(public x: number) {} }
        class Sub extends Base {
          equals(o: Base): boolean { return !super.equals(o); }
        }
        export const result = [
          new Sub(1).equals(new Base(1)),
          new Sub(1).equals(new Base(2)),
        ];`,
    },
    result: [false, true],
  },
  "a class named like a built-in, of another module": {
    files: {
      "models.ts": `${EQ}/** @derive(Eq) */
        export class File { constructor(public name: string) {} }
        export const load = (name: string) => new File(name);`,
      "main.ts": `${EQ}import { load } from "./models";
        export const result = load("a").equals(load("a"));`,
    },
    result: true,
  },
  "a class named like a built-in, which the file imports": {
    files: {
      "models.ts": `${EQ}/** @derive(Eq) */
        export class File { constructor(public name: string) {} }`,
      "main.ts": `${EQ}import { File } from "./models";
        export const result = new File("a").equals(new File("a"));`,
    },
    result: true,
  },
  "a derive without brackets, before prose": {
    files: {
      "main.ts": `${READ}/**
         * @derive Json, Debug
         * Users compare by value.
         */
        class User { constructor(public id: number) {} }
        export const result = new User(1).debug();`,
    },
    result: "User { id: 1 }",
  },
  "a typeclass that only the prose after a derive names": {
    files: {
      "main.ts": `${READ}/**
         * @derive(Json)
         * Debug it with care.
         */
        class User { constructor(public id: number) {} }
        export const text = (u: User) => u.debug();`,
    },
    keeps: "u.debug()",
  },
  "a derive of a typeclass that has no derivation": {
    files: {
      "main.ts": `/** @typeclass */
        interface Label<A> { label(a: A): string }
        /** @derive(Label) */
        class User { constructor(public id: number) {} }
        export const text = (u: User) => u.label();`,
    },
    error: ["Unknown derive: 'Label'"],
    keeps: "u.label()",
  },
  "a class named like a built-in": {
    files: {
      "main.ts": `${EQ}/** @derive(Eq) */
        class Generator { constructor(public x: number) {} }
        export const result = new Generator(1).equals(new Generator(1));`,
    },
    result: true,
  },
  "an array, although an instance matches it": {
    files: { "main.ts": `${ARRAY_EQ}export const result = [1].equals([2]);` },
    keeps: "[1].equals([2])",
  },
  "an alias of a built-in, with an instance of its own": {
    files: {
      "main.ts": `${ARRAY_EQ}const ids: Ids = [1];
        export const result = [ids.equals([2]), ids.equals([])];`,
    },
    result: [true, false],
  },
};

let dir: string;
let program: ts.Program;

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "companion-path-")));
  fs.symlinkSync(path.join(repoRoot, "node_modules"), path.join(dir, "node_modules"), "dir");
  const roots: string[] = [];
  Object.values(cases).forEach(({ files }, i) => {
    fs.mkdirSync(path.join(dir, `c${i}`));
    for (const [name, text] of Object.entries(files)) {
      const file = path.join(dir, `c${i}`, name);
      fs.writeFileSync(file, text);
      roots.push(file);
    }
  });
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
  };
  program = ts.createProgram(roots, options, ts.createCompilerHost(options, true));
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const folderOf = (name: string): string => path.join(dir, `c${Object.keys(cases).indexOf(name)}`);

function transformCase(name: string): { code: Record<string, string>; errors: string[] } {
  const folder = folderOf(name);
  const code: Record<string, string> = {};
  const errors: string[] = [];
  for (const rel of Object.keys(cases[name].files)) {
    const fileName = path.join(folder, rel);
    const text = program.getSourceFile(fileName)!.text;
    const result = transformCode(text, { program, fileName });
    code[rel] = result.code;
    errors.push(...result.diagnostics.filter((d) => d.severity === "error").map((d) => d.message));
  }
  return { code, errors };
}

/** Load `rel` as CommonJS; only relative imports have a runtime module here. */
function load(code: Record<string, string>, rel: string): Record<string, unknown> {
  const exports: Record<string, unknown> = {};
  const js = ts.transpileModule(code[rel], {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  const require = (spec: string): unknown =>
    spec.startsWith("./") ? load(code, `${spec.slice(2)}.ts`) : {};
  new Function("exports", "require", js)(exports, require);
  return exports;
}

describe("method sugar runs against the companion of the receiver's type", () => {
  it.each(Object.keys(cases))("%s", (name) => {
    const { result, error, keeps } = cases[name];
    const { code, errors } = transformCase(name);
    if (error) {
      expect(errors).toHaveLength(1);
      for (const part of error) expect(errors[0]).toContain(part);
    } else {
      expect(errors).toEqual([]);
    }
    if (keeps) expect(code["main.ts"]).toContain(keeps);
    if (error || keeps) return;
    expect(load(code, "main.ts").result, code["main.ts"]).toEqual(result);
  });

  it("leaves the places of the program's nodes as they are", () => {
    const name = "a default export";
    const file = program.getSourceFile(path.join(folderOf(name), "main.ts"))!;
    const receivers: ts.Node[] = [];
    const visit = (n: ts.Node): void => {
      if (ts.isPropertyAccessExpression(n)) receivers.push(n.expression);
      ts.forEachChild(n, visit);
    };
    visit(file);
    const placesOf = () => receivers.map(({ pos, end }) => [pos, end]);
    const before = placesOf();
    transformCase(name);
    expect(before).toHaveLength(1);
    expect(placesOf()).toEqual(before);
  });
});
