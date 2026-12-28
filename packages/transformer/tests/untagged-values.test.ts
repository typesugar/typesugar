/**
 * Where nothing is found, the message names the values that lack an `@impl` tag, with
 * the way out (PEP-073, "Moving to the tag").
 */
import { describe, expect, it } from "vitest";
import { ALWAYS_EQUAL as EQ, saidIn, type Files } from "./external-types-harness.js";

const HEAD = `import { derive, derived, implicit, summon } from "typesugar";
import type { Eq } from "@typesugar/std";
interface Item { name: string; run: () => void }
export { derive, derived, implicit, summon };
`;

/** What is said of `code` in `main.ts`. */
function said(code: string, others: Files = {}): string[] {
  return saidIn({ ...others, "main.ts": HEAD + code }, ["main.ts"]);
}

const pack = (name: string, version: string, text: string): Files => ({
  [`node_modules/${name}/index.d.ts`]: text,
  [`node_modules/${name}/package.json`]: JSON.stringify({ name, version, types: "index.d.ts" }),
});

const byName = `const byName: Eq<Item> = ${EQ};\n`;
const SUMMON = "export const eq = summon<Eq<Item>>();";

describe("one value without a tag is named", () => {
  it("by TS9001 of summon", () => {
    expect(said(byName + SUMMON)).toMatchInlineSnapshot(`
      [
        "error: [TS9001] No instance found for \`Eq<Item>\`
        = note: resolution trace for Eq<Item>:
        = note:   1. explicit-instance: Eq<Item> — not found — no @impl value for this type in scope
        = note:   2. auto-derive via Generic: Eq<Item> — FAILED — see child attempts
        = note:     generic-meta: GenericMeta for Item: { name: string } — FAILED — \`run\` can hold a function
        = note: byName (main.ts:5) is an Eq<Item>, but has no @impl tag, so nothing uses it by itself
        = help: Add /** @impl */ above it",
      ]
    `);
  });

  it("by TS9001 of implicit()", () => {
    expect(
      said(
        byName +
          "function same(a: Item, E: Eq<Item> = implicit()) { return E.equals(a, a); }\nexport const s = same({} as Item);"
      )
    ).toMatchInlineSnapshot(`
      [
        "error: [TS9001] No instance found for \`Eq<Item>\`
        = note: resolution trace for Eq<Item>:
        = note:   1. enclosing-scope: Eq<Item> — not found — not available in current implicit scope
        = note:   2. explicit-instance: Eq<Item> — not found — no @impl value for this type in scope
        = note:   3. auto-derive via Generic: Eq<Item> — FAILED — see child attempts
        = note:     generic-meta: GenericMeta for Item: { name: string } — FAILED — \`run\` can hold a function
        = note: implicit parameter: E
        = note: byName (main.ts:5) is an Eq<Item>, but has no @impl tag, so nothing uses it by itself
        = help: Add /** @impl */ above it",
      ]
    `);
  });

  it("by TS9106", () => {
    expect(said(byName + "/** @derive(Eq) */ export interface Box { item: Item }"))
      .toMatchInlineSnapshot(`
      [
        "error: [TS9106] Cannot derive Eq for 'Box'
        = note: field \`item\`: Eq<Item> — no instance in scope
        = note: byName (main.ts:5) is an Eq<Item>, but has no @impl tag, so nothing uses it by itself
        = help: Add /** @impl */ above it",
      ]
    `);
  });

  it("by TS9107", () => {
    expect(said(byName + "interface Box { item: Item }\nexport const eqBox = derived<Eq<Box>>();"))
      .toMatchInlineSnapshot(`
      [
        "error: [TS9107] Cannot derive Eq<Box>: field \`item\` has type \`Item\`, which has no Eq instance and can't be derived
        = note: field \`item\`: Eq<Item> — no instance in scope
        = note: byName (main.ts:5) is an Eq<Item>, but has no @impl tag, so nothing uses it by itself
        = help: Add /** @impl */ above it
        = help: Or write the instance of Eq<Box> by hand, with /** @impl */ above it",
      ]
    `);
  });

  it("by TS9009, where summon still derives a copy", () => {
    const code = `interface Size { w: number }\nconst eqSize: Eq<Size> = ${EQ};\nexport const eq = summon<Eq<Size>>();`;
    expect(said(code)).toMatchInlineSnapshot(`
      [
        "warning: [TS9009] No instance for \`Eq<Size>\` in scope; derived one here
        = note: eqSize (main.ts:6) is an Eq<Size>, but has no @impl tag, so nothing uses it by itself
        = help: Add /** @impl */ above it",
      ]
    `);
  });
});

// `eqSet` fits and needs an `Eq<Item>`. The constant for the whole set was used before.
describe("one for a container whose elements have no instance is named", () => {
  const eqItems = `const eqItems: Eq<Set<Item>> = ${EQ};\n`;
  const uses = {
    "by summon": "export const eq = summon<Eq<Set<Item>>>();",
    "by implicit()":
      "function same(a: Set<Item>, E: Eq<Set<Item>> = implicit()) { return E.equals(a, a); }\nexport const s = same(new Set());",
    "by @derive": "/** @derive(Eq) */ export interface Box { items: Set<Item> }",
    "by derived()": "interface Box { items: Set<Item> }\nexport const eqBox = derived<Eq<Box>>();",
    "further in": "export const eq = summon<Eq<Map<string, Set<Item>>>>();",
  };
  it.each(Object.entries(uses))("%s", (_, use) => {
    const [message, ...others] = said(eqItems + use);
    expect(others).toEqual([]);
    expect(message).toContain("which needs Eq<Item>");
    expect(message).toContain(
      "note: eqItems (main.ts:5) is an Eq<Set<Item>>, but has no @impl tag"
    );
    expect(message).toContain("help: Add /** @impl */ above it");
  });
});

describe("one in a declaration file is named, however it is written", () => {
  it.each([
    "eqItem: Eq<Item>",
    "eqItem // note\n  : Eq<Item>",
    "eqItem: // note\r\n  Eq<Item>",
    "eqItem /* a: b */ : /* c\n */ Eq /* d */ <Item>",
    "other: number, eqItem: Eq<Item>",
    "$éq: Eq<Item>",
  ])("%j", (written) => {
    const files = {
      "item.d.ts": `import type { Eq } from "@typesugar/std";
export interface Item { name: string; run: () => void }
export declare const ${written};\n`,
      "main.ts": `import { summon } from "typesugar";
import type { Eq } from "@typesugar/std";
import type { Item } from "./item";
${SUMMON}`,
    };
    const [message] = saidIn(files, ["main.ts"]);
    expect(message).toMatch(/note: (eqItem|\$éq) \(.*\) is an Eq<Item>, but has no @impl tag/);
  });
});

describe("two or more", () => {
  it("names them all, and leaves the choice", () => {
    expect(said(`${byName}const byLength: Eq<Item> = ${EQ};\n${SUMMON}`)).toMatchInlineSnapshot(`
      [
        "error: [TS9001] No instance found for \`Eq<Item>\`
        = note: resolution trace for Eq<Item>:
        = note:   1. explicit-instance: Eq<Item> — not found — no @impl value for this type in scope
        = note:   2. auto-derive via Generic: Eq<Item> — FAILED — see child attempts
        = note:     generic-meta: GenericMeta for Item: { name: string } — FAILED — \`run\` can hold a function
        = note: byName (main.ts:5) is an Eq<Item>, but has no @impl tag, so nothing uses it by itself
        = note: byLength (main.ts:6) is an Eq<Item>, but has no @impl tag, so nothing uses it by itself
        = help: Tag the one to use: write /** @impl */ above it",
      ]
    `);
  });
});

describe("a value of an installed package", () => {
  it("is declared in the file", () => {
    const old = pack(
      "old-library",
      "1.0.0",
      `import type { Eq } from "@typesugar/std";
export interface Part { id: number; run: () => void }
export declare const eqPart: Eq<Part>;`
    );
    const code = `import type { Part } from "old-library";\nexport const eq = summon<Eq<Part>>();`;
    expect(said(code, old)).toMatchInlineSnapshot(`
      [
        "error: [TS9001] No instance found for \`Eq<Part>\`
        = note: resolution trace for Eq<Part>:
        = note:   1. explicit-instance: Eq<Part> — not found — no @impl value for this type in scope
        = note:   2. auto-derive via Generic: Eq<Part> — FAILED — see child attempts
        = note:     generic-meta: GenericMeta for Part: { id: number } — FAILED — \`run\` can hold a function
        = note: eqPart ("old-library") is an Eq<Part>, but has no @impl tag, so nothing uses it by itself
        = help: Declare it here: /** @impl */ const myEqPart: Eq<Part> = eqPart; (first import { eqPart } from "old-library")",
      ]
    `);
  });
});
