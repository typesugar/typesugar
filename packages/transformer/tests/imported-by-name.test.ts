/**
 * Which instances a file imports by name (PEP-073, "Finding one"): one whose own name it imports, and
 * a type's companion with the name of its type. A member of the typeclass's namespace, or of any
 * other, comes with the import of something else.
 */
import { describe, expect, it } from "vitest";
import { transformAll, type Files } from "./external-types-harness.js";

const HEAD = `import "typesugar/required";
import { type Eq, extend, implicit, summon } from "typesugar";\n`;

const get = (name: string, type: string): string =>
  `/** @impl */ export const ${name}: Get<${type}> = { get: () => "${name}" as never };\n`;

/** A package with a typeclass whose namespace has an instance, as sql's `Get.string`. */
const LIBRARY: Files = {
  "node_modules/lib/package.json": `{"name":"lib","version":"1.0.0","types":"index.d.ts"}`,
  "node_modules/lib/index.d.ts": `/** @typeclass */
export interface Get<A> { get(v: A): A }
export declare namespace Get {
  /** @impl */ const string: Get<string>;
}`,
};
const FILES: Files = {
  ...LIBRARY,
  "mine.ts": `import type { Get } from "lib";\n${get("trimmed", "string")}`,
  "own.ts": `/** @typeclass */ export interface Own<A> { get(v: A): A }
export declare namespace Own {
  /** @impl */ const string: Own<string>;
}`,
  "of-own.ts": `import type { Own as Get } from "./own.js";\n${get("trimmed", "string")}`,
  "point.ts": `import type { Get } from "lib";
export interface Point { x: number }
export declare namespace Point {
  /** @impl */ const get: Get<Point>;
  /** @impl */ const text: Get<string>;
}`,
  "instances.ts": `import type { Get } from "lib";
export declare namespace Instances {
  /** @impl */ const text: Get<string>;
  export interface Money { cents: number }
  export namespace Money {
    /** @impl */ export const get: Get<Money>;
  }
}`,
  "far.ts": `import type { Get } from "lib";
import type { Instances } from "./instances.js";
import type { Point } from "./point.js";
${get("farText", "string")}${get("farPoint", "Point")}${get("farMoney", "Instances.Money")}`,
  "option.ts": `/** @typeclass */ export interface Empty<F> { readonly of: F; empty(): string }
interface TypeFunction { readonly __kind__: unknown; readonly _: unknown }
export interface Option<A> { value?: A }
export interface OptionF extends TypeFunction { readonly _: Option<this["__kind__"]> }
export declare namespace Option {
  /** @impl */ const empty: Empty<OptionF>;
}`,
  "far-option.ts": `import type { Empty, OptionF } from "./option.js";
/** @impl */ export const farEmpty: Empty<OptionF> = { of: null!, empty: () => "far" };`,
};

/** The instance that each way to ask for a `Get<type>` uses, in a file with `imports`: one, or its error. */
function used(imports: string, type = "string", typeclass = "Get"): string {
  const { code, diagnostics } = transformAll(
    {
      ...FILES,
      "main.ts": `${HEAD}${imports}
declare const x: ${type};
function by<A>(v: A, g: ${typeclass}<A> = implicit()): A { return g.get(v); }
export const summoned = () => summon<${typeclass}<${type}>>();
export const passed = () => by<${type}>(x);
export const extended = () => extend(x).get();`,
    },
    ["main.ts"]
  );
  const errors = diagnostics["main.ts"].filter((d) => d.startsWith("error"));
  if (errors.length > 0) {
    const said = errors.map((d) => /\[TS9052\][^]*?note: ([^\n]*\)) are/.exec(d)?.[1] ?? d);
    expect(said).toEqual([said[0], said[0], said[0]]);
    return `error: ${said[0]}`;
  }
  const main = code["main.ts"];
  const [, summoned] = /summoned = \(\) => ([\w.]+);/.exec(main) ?? [];
  expect(main).toContain(`extended = () => ${summoned}.get(x)`);
  // It can call a copy of the function, with what the instance does.
  expect(main.includes(`(x, ${summoned});`) || main.includes(`return "${summoned}"`)).toBe(true);
  return summoned;
}

const GET = `import { Get } from "lib";\n`;

describe("a member of the typeclass's namespace", () => {
  it("is the package's: one's own comes before it, however either is imported", () => {
    expect(used(GET)).toBe("Get.string");
    expect(used(`${GET}import "./mine.js";`)).toBe("trimmed");
    expect(used(`${GET}import { trimmed } from "./mine.js";`)).toBe("trimmed");
    expect(used(`import { Get as G } from "lib";\nimport "./mine.js";`, "string", "G")).toBe(
      "trimmed"
    );
  });

  it("is as near as one that comes with another import, if the project declares the typeclass", () => {
    const own = `import { Own } from "./own.js";\n`;
    expect(used(own, "string", "Own")).toBe("Own.string");
    expect(used(`${own}import "./of-own.js";`, "string", "Own")).toBe(
      `error: Own.string ("./own.js") and trimmed ("./of-own.js")`
    );
    expect(used(`${own}import { trimmed } from "./of-own.js";`, "string", "Own")).toBe("trimmed");
  });

  it("is used where the file gives it a name", () => {
    const named = `/** @impl */ const text: Get<string> = Get.string;`;
    expect(used(`${GET}import { trimmed } from "./mine.js";\n${named}`)).toBe("text");
  });
});

describe("a member of another namespace", () => {
  const spaces = (name: string): string =>
    `${GET}import { ${name} } from "./${name.toLowerCase()}.js";\n`;

  it("has the place of its type's name, in its type's own", () => {
    expect(used(`${spaces("Point")}import "./far.js";`, "Point")).toBe("Point.get");
    expect(used(`${spaces("Point")}import { farPoint } from "./far.js";`, "Point")).toBe(
      `error: Point.get ("./point.js") and farPoint ("./far.js")`
    );
  });

  it.each([
    ["for another type than that of the namespace", "Point", "Point.text", "string", "farText"],
    ["in a namespace of instances", "Instances", "Instances.text", "string", "farText"],
    [
      "in the companion of a type in a namespace",
      "Instances",
      "Instances.Money.get",
      "Instances.Money",
      "farMoney",
    ],
  ])("comes with another import: %s", (_, name, member, type, far) => {
    expect(used(spaces(name), type)).toBe(member);
    expect(used(`${spaces(name)}import "./far.js";`, type)).toBe(
      `error: ${member} ("./${name.toLowerCase()}.js") and ${far} ("./far.js")`
    );
    expect(used(`${spaces(name)}import { ${far} } from "./far.js";`, type)).toBe(far);
  });

  it("has the place of its type's name for a type constructor too", () => {
    const { code, diagnostics } = transformAll(
      {
        ...FILES,
        "main.ts": `${HEAD}import { type Empty, Option, type OptionF } from "./option.js";
import "./far-option.js";
export const is = summon<Empty<OptionF>>();`,
      },
      ["main.ts"]
    );
    expect(diagnostics["main.ts"]).toEqual([]);
    expect(code["main.ts"]).toContain("is = Option.empty");
  });
});

it("a derive chooses the same for a field", () => {
  const files = (second: string): Files => ({
    "id.ts": `export interface Id { n: number }`,
    "one.ts": `import type { Eq } from "typesugar"; import type { Id } from "./id.js";
export declare namespace Eqs {
  /** @impl */ const one: Eq<Id>;
}`,
    "two.ts": `import type { Eq } from "typesugar"; import type { Id } from "./id.js";
/** @impl */ export const two: Eq<Id> = { equals: () => true, notEquals: () => false };`,
    "main.ts": `${HEAD}import type { Id } from "./id.js"; import { Eqs } from "./one.js"; import ${second}"./two.js";
/** @derive(Eq) */ export interface User { id: Id }`,
  });
  const both = transformAll(files("")).diagnostics["main.ts"].join("\n");
  expect(both).toContain("[TS9052]");
  expect(both).toContain(
    "help: Import two by name to use it, or declare the one to use in this file, such as " +
      "/** @impl */ const eqId: Eq<Id> = Eqs.one;"
  );
  const named = transformAll(files("{ two } from ")).code["main.ts"];
  expect(named).toContain("two.equals(");
  expect(named).not.toContain("Eqs.one.equals(");
});

// 0.5 used Get.string here.
it("a warning says that one's own is used, and how to have the member", () => {
  const main = `${HEAD}${GET}import "./mine.js";\nexport const is = summon<Get<string>>();`;
  const { diagnostics } = transformAll({ ...FILES, "main.ts": main }, ["main.ts"]);
  const [warning, ...more] = diagnostics["main.ts"];
  expect(more).toEqual([]);
  expect(warning).toContain("[TS9053] This Get<string> is trimmed");
  expect(warning).toContain(
    "To use Get.string, declare: /** @impl */ const getString: Get<string> = Get.string;"
  );
});
