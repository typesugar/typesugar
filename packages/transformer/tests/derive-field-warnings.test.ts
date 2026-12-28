/**
 * What a derive says of the instances its fields use (PEP-073 Wave 0): TS9052,
 * TS9053, TS9054 and TS9109, with the text of each: the instances, the step
 * that decided, and the way out.
 */
import type * as ts from "typescript";
import { describe, it, expect } from "vitest";
import {
  type FieldInstances,
  registerGenericDerivation,
  stdTypeclass,
  writeFieldInstance,
} from "@typesugar/macros";
import { ALWAYS_EQUAL as EQ, mainOf, saidIn, type Files } from "./external-types-harness.js";

/** The diagnostics of `main.ts`, without the `[TS…]` of hints that aren't about this. */
function said(code: string, others: Files = {}): string[] {
  return saidIn({ ...others, "main.ts": `import { derive } from "typesugar";\n${code}` });
}

const STD = `import type { Clone, Eq, Hash, Json } from "@typesugar/std";`;
const CASELESS = `const caseless: Eq<string> = ${EQ};`;

describe("TS9054: a field now uses an instance that 0.5 ignored", () => {
  it("names the fields and the instance, once for the type", () => {
    expect(
      said(`${STD}
/** @impl */ ${CASELESS}
/** @derive(Eq) */ interface One { name: string }
/** @derive(Eq) */ interface All { name: string; tags: string[]; size: "s" | "m"; n: number }`)
    ).toEqual([
      `warning: [TS9054] \`name\` is now compared by caseless. typesugar 0.5 ignored it
  = help: To keep the new comparison, do nothing. This warning goes in a later release
  = help: To go back to ===, remove the @impl tag from caseless. Other uses of caseless change too`,
      `warning: [TS9054] \`name\`, \`tags\` and \`size\` are now compared by caseless. typesugar 0.5 ignored it
  = help: To keep the new comparison, do nothing. This warning goes in a later release
  = help: To go back to ===, remove the @impl tag from caseless. Other uses of caseless change too`,
    ]);
  });

  it("names a second instance in a note", () => {
    expect(
      said(`${STD}
/** @impl */ ${CASELESS}
/** @impl */ const eqBag: Eq<number[]> = ${EQ};
/** @derive(Eq) */ interface T { name: string; bag: number[] }`)
    ).toEqual([
      `warning: [TS9054] \`name\` is now compared by caseless. typesugar 0.5 ignored it
  = note: \`bag\` is now compared by eqBag, which it ignored too
  = help: To keep the new comparison, do nothing. This warning goes in a later release
  = help: To go back to ===, remove the @impl tag from caseless. Other uses of caseless change too
  = help: To go back to comparing each element, remove the @impl tag from eqBag. Other uses of eqBag change too`,
    ]);
  });

  it("says for Json what is at stake", () => {
    expect(
      said(`${STD}
type Cents = number & { readonly __brand: "Cents" };
/** @impl */ const jsonCents: Json<Cents> = { toJson: String, fromJson: (j) => Number(j) as Cents };
/** @derive(Json) */ interface Item { price: Cents }`)
    ).toEqual([
      `warning: [TS9054] \`price\` is now written by jsonCents. typesugar 0.5 ignored it
  = note: JSON stored by an earlier version may no longer be read back
  = help: To keep the new form, do nothing. This warning goes in a later release
  = help: To go back to the old form, remove the @impl tag from jsonCents. Other uses of jsonCents change too`,
    ]);
  });

  it("gives another way back where the tag is a package's", () => {
    const library = {
      "node_modules/old-library/index.d.ts": `import type { Eq } from "@typesugar/std";
/** @impl */ export declare const looseEq: Eq<string>;`,
      "node_modules/old-library/package.json": `{"name":"old-library","version":"1.0.0","types":"index.d.ts"}`,
    };
    expect(
      said(
        `${STD}
import { looseEq } from "old-library";
/** @derive(Eq) */ interface T { name: string }
export { looseEq };`,
        library
      )
    ).toEqual([
      `warning: [TS9054] \`name\` is now compared by looseEq. typesugar 0.5 ignored it
  = help: To keep the new comparison, do nothing. This warning goes in a later release
  = help: To go back to ===, import { eqString } from "@typesugar/std" and declare: /** @impl */ const myEqString: Eq<string> = eqString;`,
    ]);
  });

  it("says what to do where the instance stands below the type", () => {
    const text = (below: string): string[] =>
      said(`${STD}
/** @derive(Eq) */ interface T { name: string }
${below}`);
    expect(text(`/** @impl */ ${CASELESS}`)).toEqual([
      `warning: [TS9054] \`name\` is now compared by caseless. typesugar 0.5 ignored it
  = help: To keep the new comparison, do nothing. This warning goes in a later release
  = help: If \`T.Eq\` is used while this file loads, declare \`caseless\` above it
  = help: To go back to ===, remove the @impl tag from caseless. Other uses of caseless change too`,
    ]);
    // A class around the call isn't the type that is derived.
    expect(
      said(`${STD}
import { summon } from "typesugar";
interface T { name: string }
export class Shelf { static readonly eq = summon<Eq<T>>(); }
/** @impl */ ${CASELESS}`).filter((d) => d.includes("TS9054"))
    ).toEqual([
      expect.stringContaining("If the derived instance is used while this file loads, declare"),
    ]);
  });

  it("says it once for a type, however often it is derived", () => {
    const codes = said(`${STD}
import { summon } from "typesugar";
interface Key { name: string; other: string }
/** @impl */ ${CASELESS}
export const all = [
  summon<Hash<Key>>(), summon<Hash<Key>>(), summon<Eq<Key>>(), summon<Eq<Key>>(), summon<Hash<Key>>(),
];`).filter((d) => !d.includes("TS9009"));
    expect(codes.map((d) => d.split("\n")[0])).toEqual([
      "warning: [TS9054] `name` and `other` are now compared by caseless. typesugar 0.5 ignored it",
      "warning: [TS9109] `name` and `other` are compared by caseless, but hashed as if by ===",
    ]);
  });

  it("says nothing for an untagged instance, std's own, or a constant that only names it", () => {
    expect(
      said(`${STD}
import { eqNumber, eqString } from "@typesugar/std";
const close: Eq<number> = ${EQ};
/** @impl */ const eqText: Eq<string> = eqString;
/** @derive(Eq, Hash) */ interface T { name: string; n: number }
export { close, eqNumber };`)
    ).toEqual([]);
  });

  it("says nothing for a type that 0.5 refused to derive", () => {
    expect(
      said(`${STD}
import type { Ord, Show } from "@typesugar/std";
/** @impl */ const ordAny: Ord<string> = { ...null! };
/** @impl */ const showAny: Show<string> = { show: String };
/** @impl */ const hashAny: Hash<string> = { hash: () => 1 };
/** @derive(Ord) */ interface A { size: "s" | "m"; name: string }
/** @derive(Show) */ interface B { pair: [string, number]; name: string }
/** @derive(Hash) */ interface C { size: "s" | "m"; name: string }
/** @derive(Hash) */ type D = { kind: "a"; size: "s" | "m" } | { kind: "b"; name: string };`)
    ).toEqual([]);
    expect(
      said(`import type { Ord } from "@typesugar/std";
/** @impl */ const ordAny: Ord<string> = { ...null! };
/** @derive(Ord) */ type T = { kind: "a"; size: "s" | "m" } | { kind: "b"; n: number };`)
    ).toHaveLength(1);
  });

  it("says nothing for an array whose elements 0.5 looked up", () => {
    expect(
      said(`${STD}
interface Coin { cents: number }
/** @impl */ const eqCoin: Eq<Coin> = ${EQ};
/** @derive(Eq) */ interface Purse { coin: Coin; coins: Coin[] }`)
    ).toEqual([]);
  });
});

describe("TS9053: an instance that came with an import of something else", () => {
  const BAG = {
    "bag.ts": `import type { Eq } from "@typesugar/std";
export const helper = 1;
/** @impl */ export const eqPair: Eq<[string, number]> = ${EQ};
/** @impl */ export const loose: Eq<string> = ${EQ};`,
  };

  it("where std's own, which the derive writes in place, would be used without it", () => {
    expect(
      said(
        `${STD}
import { helper } from "./bag.js";
/** @derive(Eq) */ interface T { pair: [string, number]; name: string }
export { helper };`,
        BAG
      )
    ).toEqual([
      `warning: [TS9053] \`pair\` compares with eqPair, which "./bag.js" also exports, not with eqTuple
  = note: eqPair is for exactly [string, number]. The best match wins, however it was imported
  = help: To keep it, import eqPair by name. Other uses in this file can change too
  = help: To use eqTuple(eqString, eqNumber), import { eqTuple, eqString, eqNumber } from "@typesugar/std" and declare: /** @impl */ const eqStringNumber: Eq<[string, number]> = eqTuple(eqString, eqNumber);`,
      `warning: [TS9053] \`name\` compares with loose, which "./bag.js" also exports, not with eqString
  = note: A derive uses the instance in scope for a field, however it was imported
  = help: To keep it, import loose by name. Other uses in this file can change too
  = help: To use eqString, import it by name. Other uses in this file can change too`,
    ]);
  });

  it("once for all the fields that use it", () => {
    expect(
      said(
        `${STD}
import { helper } from "./bag.js";
/** @impl */ const eqId: Eq<Id> = ${EQ};
type Id = string & { readonly __brand: "Id" };
/** @derive(Eq) */ interface T { name: string; tags: string[]; note?: string; pair: [string, number] }
/** @derive(Eq) */ interface U { name: string }
export { helper };`,
        BAG
      ).map((d) => d.split("\n")[0])
    ).toEqual([
      'warning: [TS9053] `name`, `tags` and `note` compare with loose, which "./bag.js" also exports, not with eqString',
      'warning: [TS9053] `pair` compares with eqPair, which "./bag.js" also exports, not with eqTuple',
      'warning: [TS9053] `name` compares with loose, which "./bag.js" also exports, not with eqString',
    ]);
  });

  it("names each alternative where the fields have several", () => {
    expect(
      said(
        `${STD}
import { helper } from "./loose.js";
type Sku = string & { readonly __brand: "Sku" };
/** @impl */ const eqAB: Eq<"a" | "b"> = ${EQ};
/** @derive(Clone) */ interface T { name: string; all: [string, number] }
/** @derive(Eq) */ interface U { name: string; sku: Sku }
export { helper, eqAB };`,
        {
          "loose.ts": `import type { Clone, Eq } from "@typesugar/std";
export const helper = 1;
/** @impl */ export const copyText: Clone<string> = { clone: (a) => a };
/** @impl */ export const loose: Eq<string> = ${EQ};`,
        }
      )
        .map((d) => d.split("\n")[0])
        .filter((d) => d.includes("TS9053"))
    ).toEqual([
      'warning: [TS9053] `name` and `all` are copied by copyText, which "./loose.js" also exports, not by cloneString',
      'warning: [TS9053] `name` and `sku` compare with loose, which "./loose.js" also exports, not with eqString',
    ]);
  });

  it("says how to import a default export, which counts as imported by name then", () => {
    const loose = {
      "loose.ts": `import type { Eq } from "@typesugar/std";
export const helper = 1;
/** @impl */ const loose: Eq<string> = ${EQ};
export default loose;`,
    };
    const T = "/** @derive(Eq) */ interface T { name: string }\nexport { helper };";
    expect(said(`${STD}\nimport { helper } from "./loose.js";\n${T}`, loose)).toEqual([
      `warning: [TS9053] \`name\` compares with loose, which "./loose.js" also exports, not with eqString
  = note: A derive uses the instance in scope for a field, however it was imported
  = help: To keep it, import it: import loose from "./loose.js". Other uses in this file can change too
  = help: To use eqString, import it by name. Other uses in this file can change too`,
    ]);
    const after = said(`${STD}\nimport mine, { helper } from "./loose.js";\n${T}`, loose);
    expect(after.map((d) => d.split("\n")[0])).toEqual([
      "warning: [TS9054] `name` is now compared by mine. typesugar 0.5 ignored it",
    ]);
  });

  it("where it is a better match than the file's own", () => {
    expect(
      said(
        `${STD}
import { type Size } from "./size.js";
import { helper } from "./more.js";
/** @impl */ ${CASELESS}
/** @derive(Eq) */ interface T { size: Size }
export { helper };`,
        {
          "size.ts": `export type Size = "s" | "m";`,
          "more.ts": `import type { Eq } from "@typesugar/std";
import type { Size } from "./size.js";
export const helper = 1;
/** @impl */ export const eqSize: Eq<Size> = ${EQ};`,
        }
      )
    ).toEqual([
      `warning: [TS9053] \`size\` compares with eqSize, which "./more.js" also exports, not with caseless
  = note: eqSize is for exactly Size. The best match wins, however it was imported
  = help: To keep it, import eqSize by name. Other uses in this file can change too
  = help: To use caseless, declare: /** @impl */ const eqSize: Eq<Size> = caseless;`,
    ]);
  });

  it("the way back in its help ends it", () => {
    expect(
      said(
        `${STD}
import { eqString } from "@typesugar/std";
import { helper } from "./bag.js";
/** @derive(Eq) */ interface T { name: string }
export { helper, eqString };`,
        BAG
      )
    ).toEqual([]);
  });

  it("not where it is imported by name, or comes with its own type", () => {
    const codes = said(
      `${STD}
import { eqPair } from "./bag.js";
import { type Sku } from "./sku.js";
/** @derive(Eq) */ interface T { pair: [string, number]; sku: Sku }
export { eqPair };`,
      {
        ...BAG,
        "sku.ts": `import type { Eq } from "@typesugar/std";
export type Sku = string & { readonly __brand: "Sku" };
/** @impl */ export const eqSku: Eq<Sku> = ${EQ};`,
      }
    ).filter((d) => d.includes("TS9053"));
    expect(codes).toEqual([]);
  });
});

describe("a derive whose fields use a typeclass of another package", () => {
  registerGenericDerivation(
    { module: "@typesugar/transformer", name: "Row" },
    {
      typeclassName: "Row",
      fieldTypeclass: null,
      hasFieldInstance: () => true,
      deriveProduct(ctx, _typeName, { fieldNames = [] }, { type }) {
        const { typeChecker: checker, factory } = ctx;
        const instances: FieldInstances = {
          typeclass: stdTypeclass("Eq"),
          // It could do without an instance for a list.
          makeFrom: ({ type: list }) =>
            checker.isArrayType(list)
              ? { type: checker.getTypeArguments(list as ts.TypeReference)[0], make: (one) => one }
              : undefined,
        };
        return factory.createArrayLiteralExpression(
          fieldNames.map((name) => {
            const field = checker.getTypeOfSymbol(type.getProperty(name)!);
            return writeFieldInstance(ctx, instances, name, field);
          })
        );
      },
    }
  );
  const FILES = {
    "row.ts": `import type { Eq } from "@typesugar/std";
export interface Row<A> extends Array<Eq<any>> { of?: A }`,
    "home.ts": `import type { Eq } from "@typesugar/std";
export class Home { at = 1 }
/** @impl */ export const eqHome: Eq<Home> = ${EQ};`,
    "short.ts": `import type { Eq } from "@typesugar/std";
export const helper = 1;
/** @impl */ export const short: Eq<string> = ${EQ};`,
  };
  const derived = (code: string) => {
    const { code: out, said } = mainOf({
      ...FILES,
      "main.ts": `import type { Row } from "./row.js";\n${code}`,
    });
    return { out, said: said.split("\n")[0] };
  };

  // `Ord` is an import of something else from that package.
  it("uses that package's instances without a warning", () => {
    const { out, said } = derived(`import type { Ord } from "@typesugar/std";
import { Home } from "./home.js";
/** @derive(Row) */ export interface Place { name: string; all: Home[] }`);
    expect(said).toBe("");
    expect(out).toMatch(/eqString, .*eqArray\(.*eqHome/);
  });

  it("uses a nearer one, with TS9053 if that came with an import of something else", () => {
    const { out, said } = derived(`import type { Ord } from "@typesugar/std";
import { helper } from "./short.js";
/** @derive(Row) */ export interface Place { name: string }
export { helper };`);
    expect(said).toBe(
      'warning: [TS9053] `name` is handled by short, which "./short.js" also exports, not by eqString'
    );
    expect(out).toContain("[short]");
  });

  it("finds them where the file imports nothing from that package", () => {
    const { out, said } = derived(`/** @derive(Row) */ export interface Place { name: string }`);
    expect(said).toBe("");
    expect(out).toContain("eqString]");
  });
});

describe("TS9052: two instances that fit equally well", () => {
  const BAGS = {
    "bag.ts": `import type { Eq } from "@typesugar/std";
export const helper = 1;
/** @impl */ export const eqBag: Eq<string[]> = ${EQ};`,
    "bag-too.ts": `import type { Eq } from "@typesugar/std";
export const helperToo = 1;
/** @impl */ export const eqBagToo: Eq<string[]> = ${EQ};`,
  };

  it("both came with an import of something else", () => {
    expect(
      said(
        `${STD}
import { helper } from "./bag.js";
import { helperToo } from "./bag-too.js";
/** @derive(Eq) */ interface T { tags: string[] }
export { helper, helperToo };`,
        BAGS
      )
    ).toEqual([
      `error: [TS9052] Two instances fit Eq<string[]> equally well
  = note: The field is \`tags\`
  = note: eqBag ("./bag.js") and eqBagToo ("./bag-too.js") are both for string[], and both came with an import of something else
  = help: Import the one to use by name`,
    ]);
  });

  it("the nearer one is used, so an import by name or a declaration ends it", () => {
    const codes = said(
      `${STD}
import { eqBag } from "./bag.js";
import { helperToo } from "./bag-too.js";
/** @derive(Eq) */ interface T { tags: string[] }
export { eqBag, helperToo };`,
      BAGS
    );
    expect(codes).toHaveLength(1);
    expect(codes[0]).toContain("`tags` is now compared by eqBag");
  });

  it("two for an object, which 0.5 called a missing one", () => {
    expect(
      said(`${STD}
interface Coin { cents: number }
/** @impl */ const eqA: Eq<Coin> = ${EQ};
/** @impl */ const eqB: Eq<Coin> = ${EQ};
/** @derive(Eq) */ interface T { coins: Coin[] }`)
    ).toEqual([
      "warning: @impl Eq<Coin>: 'Coin.Eq' is already provided by 'eqA' in this file; no second companion generated for 'eqB'. Two instances of Eq<Coin> in one scope are ambiguous.",
      `error: [TS9052] Two instances fit Eq<Coin> equally well
  = note: The field is \`coins\`
  = note: Eq<Coin[]> needs Eq<Coin>
  = note: eqA (main.ts:4) and eqB (main.ts:5) are both for Coin, and both are in this file
  = help: Remove the @impl tag from all but the one to use`,
    ]);
  });
});

describe("TS9109: Eq uses an instance for a field, and Hash doesn't", () => {
  it("for the fields of each such instance, in a type that derives both", () => {
    const text = (d: string): string => d.split("\n")[0];
    expect(
      said(`${STD}
/** @impl */ ${CASELESS}
/** @derive(Eq, Hash) */ interface Key { name: string; n: number; size: "s" | "m" }
/** @derive(Hash, Eq) */ interface Other { name: string }`).map(text)
    ).toEqual([
      "warning: [TS9054] `name` and `size` are now compared by caseless. typesugar 0.5 ignored it",
      "warning: [TS9109] `name` and `size` are compared by caseless, but hashed as if by ===",
      "warning: [TS9054] `name` is now compared by caseless. typesugar 0.5 ignored it",
      "warning: [TS9109] `name` is compared by caseless, but hashed as if by ===",
    ]);
  });

  it("not when Hash uses one as well, or the type derives only Eq", () => {
    const codes = said(`${STD}
/** @impl */ ${CASELESS}
/** @impl */ const hashCaseless: Hash<string> = { hash: (a) => a.length };
/** @derive(Eq, Hash) */ interface Key { name: string }
/** @derive(Eq) */ interface Only { name: string }`);
    expect(codes.filter((d) => d.includes("TS9109"))).toEqual([]);
  });
});

describe("TS9052: a tie in what an instance needs", () => {
  it("names the typeclass of the two that fit", () => {
    const [error] = said(`import type { Eq, Ord } from "@typesugar/std";
interface Money { cents: number }
interface Sorted<A> { items: A[] }
/** @impl */ const byCents: Ord<Money> = { compare: (a, b) => a.cents - b.cents } as Ord<Money>;
/** @impl */ const byName: Ord<Money> = { compare: () => 0 } as Ord<Money>;
/** @impl */ function eqSorted<A>(O: Ord<A>): Eq<Sorted<A>> { return ${EQ}; }
/** @derive(Eq) */ interface Order { lines: Sorted<Money> }`).filter((d) => d.startsWith("error"));
    expect(error).toContain("[TS9052] Two instances fit Ord<Money> equally well");
    expect(error).toContain("The field is `lines`");
  });
});

describe("the help for a field that a derive refuses", () => {
  it.each(["Ord", "Hash", "Show"])("%s doesn't ask for an instance that it wouldn't use", (tc) => {
    const derive = (type: string): string =>
      mainOf({
        "main.ts": `import type { ${tc} } from "typesugar";
class Money { constructor(readonly cents: number) {} }
/** @derive(${tc}) */ export interface Order { at: ${type} }
`,
      }).said;
    expect(derive("Money")).toContain("[TS9106]");
    expect(derive("Money")).not.toContain("Declare one");
    expect(derive("Money[]")).toContain(`: ${tc}<Money[]> = …`);
  });
});
