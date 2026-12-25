/**
 * An instance from a package's compiled `.d.ts` has no method bodies to
 * inline, so a call passing it keeps dictionary passing. A call that names
 * the instance said so (TS9602); the same call completed by `= implicit()`
 * did not, and docs/guides/specialize.md claimed it was specialized.
 */
import { describe, it, expect } from "vitest";
import * as path from "path";
import { transformCode } from "../src/pipeline.js";

const fileName = path.resolve(__dirname, "__specialize_dts_instance__.ts");

const SORT = `function sortWith<T>(items: T[], ord: Ord<T> = implicit()): T[] {
  return items.slice().sort((a, b) => ord.compare(a, b));
}
`;

function expand(code: string) {
  const r = transformCode(code, { fileName, transformerConfig: { cacheDir: false } });
  return {
    code: r.code,
    warnings: r.diagnostics.filter((d) => d.severity === "warning").map((d) => d.message),
    information: r.diagnostics
      .filter((d) => d.severity === "info")
      .map((d) => ({ message: d.message, text: code.slice(d.start, d.start + d.length) })),
    errors: r.diagnostics.filter((d) => d.severity === "error").map((d) => d.message),
  };
}

describe("TS9602 for an instance from a .d.ts (std's ordNumber)", () => {
  it("implicit() fills ordNumber, keeps dictionary passing, and says so at the call", () => {
    const r = expand(`import { implicit } from "typesugar";
import { ordNumber, type Ord } from "@typesugar/std";
${SORT}
export const viaImplicit = sortWith([3, 1, 2]);
export const named = sortWith([3, 1, 2], ordNumber);
`);
    expect(r.errors).toEqual([]);
    expect(r.code).toContain("export const viaImplicit = sortWith([3, 1, 2], ordNumber);");
    expect(r.code).toContain("export const named = sortWith([3, 1, 2], ordNumber);");
    expect(r.warnings).toEqual([]);
    expect(r.information).toEqual([
      {
        message: expect.stringMatching(
          /\[TS9602\] Auto-specialization of sortWith skipped — instance 'ordNumber' is only visible as a declaration \(from a \.d\.ts\)/
        ),
        text: "sortWith([3, 1, 2])",
      },
      {
        message: expect.stringMatching(/\[TS9602\].*'ordNumber'/),
        text: "sortWith([3, 1, 2], ordNumber)",
      },
    ]);
  });

  it("implicit() with only the type imported: the instance is imported, and the same message", () => {
    const r = expand(`import { implicit } from "typesugar";
import type { Ord } from "@typesugar/std";
${SORT}
export const viaImplicit = sortWith([3, 1, 2]);
`);
    expect(r.errors).toEqual([]);
    expect(r.code).toMatch(/import \{ ordNumber \} from "@typesugar\/std";/);
    expect(r.information.map((w) => w.message)).toEqual([
      expect.stringMatching(
        /\[TS9602\] Auto-specialization of sortWith skipped — instance 'ordNumber'/
      ),
    ]);
  });

  it("an instance in source is still specialized, with no message", () => {
    const r = expand(`import { implicit } from "typesugar";
import type { Ord } from "@typesugar/std";
/** @impl Ord<number> */
const numberOrd: Ord<number> = {
  compare: (a, b) => (a < b ? -1 : a > b ? 1 : 0),
  equals: (a, b) => a === b,
  notEquals: (a, b) => a !== b,
  lessThan: (a, b) => a < b,
  lessThanOrEqual: (a, b) => a <= b,
  greaterThan: (a, b) => a > b,
  greaterThanOrEqual: (a, b) => a >= b,
};
${SORT}
export const viaImplicit = sortWith([3, 1, 2]);
`);
    expect(r.errors).toEqual([]);
    expect([...r.warnings, ...r.information]).toEqual([]);
    expect(r.code).toMatch(
      /export const viaImplicit = __typesugar___sortWith_\w+__\(\[3, 1, 2\]\);/
    );
  });
});

describe("no TS9602 for a package function that makes an instance", () => {
  it("eqSet(eqString): the instance for a container, made once", () => {
    const r = expand(`import { eqRecord, eqSet, eqString, type Eq } from "@typesugar/std";
const eqId: Eq<number> = { equals: (a, b) => a === b, notEquals: (a, b) => a !== b };
/** @impl */
export const eqTags: Eq<Set<string>> = eqSet(eqString);
/** @impl */
export const eqStock: Eq<Record<string, number>> = eqRecord(eqId);
`);
    expect(r.errors).toEqual([]);
    expect([...r.warnings, ...r.information]).toEqual([]);
    expect(r.code).toContain("eqSet(eqString)");
  });

  it("still reports one in a function, which makes the instance at each call", () => {
    const r = expand(`import { eqSet, eqString } from "@typesugar/std";
export function sameTags(a: Set<string>, b: Set<string>): boolean {
  return eqSet(eqString).equals(a, b);
}
`);
    expect(r.information.map((w) => w.message)).toEqual([expect.stringContaining("TS9602")]);
  });

  it("still reports when an ordinary call passes the instance", () => {
    const r = expand(`import { eqString, type Eq } from "@typesugar/std";
function same<A>(a: A, b: A, E: Eq<A>): boolean { return E.equals(a, b); }
export const s = same("a", "b", eqString);
`);
    expect(r.information.map((w) => w.message)).toEqual([expect.stringContaining("TS9602")]);
  });
});
