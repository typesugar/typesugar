/** Where the type in an `@opaque` tag ends, and its description begins. */

import * as ts from "typescript";
import { describe, expect, it } from "vitest";
import { typeInTag } from "./tag-type.js";

const TYPES: readonly [comment: string, type: string | undefined][] = [
  ["number", "number"],
  ["number The distance", "number"],
  ["number, in metres", "number"],
  ["A | null - the value", "A | null"],
  // A full stop that ends the type, and others.
  ["number.", "number"],
  ["Date. A date", "Date"],
  ["Date. the date it was made. Never null.", "Date"],
  ["ns.Type. More", "ns.Type"],
  ["A | B. More", "A | B"],
  ['"a. b" | "c"', '"a. b" | "c"'],
  ['{ label: "x. y" } a label', '{ label: "x. y" }'],
  ['import("./x.js").Y. More', 'import("./x.js").Y'],
  ["A /* one. */ | B", "A /* one. */ | B"],
  // JSDoc's braces.
  ["{number}", "number"],
  ["{ number }", "number"],
  ["{A | null} the value", "A | null"],
  ["{string[]}", "string[]"],
  ["{Intl.NumberFormat}", "Intl.NumberFormat"],
  ['{"a" | "b"}', '"a" | "b"'],
  ["{(n: number) => number}", "(n: number) => number"],
  ["{{ value: number; unit: string }} an amount", "{ value: number; unit: string }"],
  ["{ value: number; unit: string } an amount", "{ value: number; unit: string }"],
  // A bracket left open, and a part missing.
  ["string [see the docs]", undefined],
  ["Map<string", undefined],
  ["{ a: number", undefined],
  ["(a: number", undefined],
  ["A extends", undefined],
  ["= 3", undefined],
  ["", undefined],
];

describe("typeInTag", () => {
  it.each(TYPES)("%s", (comment, type) => {
    const found = typeInTag(comment);
    expect(found?.text).toBe(type);
    if (!found) return;
    const source = ts.createSourceFile("t.ts", `type T = ${found.text};`, ts.ScriptTarget.Latest);
    expect((source as unknown as { parseDiagnostics: unknown[] }).parseDiagnostics).toEqual([]);
  });
});
