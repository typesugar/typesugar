/**
 * `extend()` macro regression tests (backlog item found during the PEP-052
 * confidence audit, not part of any wave).
 *
 * Two independent bugs in the same macro:
 *
 * 1. Double-invocation codegen: `extend(value).method(args)` is a two-call
 *    chain. Without `chainable: true`, the transformer only handed `expand()`
 *    the inner `extend(value)` call — but `expand()` already generated the
 *    FULL `instance.method(...)` call, so the untouched outer
 *    `.method(args)` from the original source applied the method a second
 *    time on top of it.
 * 2. Blind first-candidate dispatch: when more than one `@typeclass` declares
 *    a method with the same name, the macro picked whichever came first from
 *    `getTypeclassesDeclaringMethod` (arbitrary order) without checking
 *    whether that typeclass actually has an instance for the value's type —
 *    so a typeclass with no instance could win over one that does.
 */

import { describe, it, expect } from "vitest";
import { transformCode } from "../src/pipeline.js";

describe("extend() macro", () => {
  it("does not invoke the method twice (chainable dispatch)", () => {
    const code = `
import { extend } from "@typesugar/typeclass";

/** @typeclass */
interface Greet<A> {
  greet(a: A): string;
}

/** @impl("Greet<number>") */
const greetNumber = {
  greet: (n: number) => \`hello \${n}\`,
};

declare const n: number;
export const r = extend(n).greet();
`.trim();

    const result = transformCode(code, { fileName: "extend-no-double-invoke.ts" });
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(result.code).not.toContain("extend(");
    // Exactly one `.greet(` call — the pre-fix bug left a second, outer
    // `.greet()` wrapping the macro's own fully-formed replacement.
    expect(result.code.match(/\.greet\(/g)).toHaveLength(1);
    // The resolved instance is called directly — there is no runtime
    // `Greet.summon` (deep review typeclass #12).
    expect(result.code).toContain("greetNumber.greet(n)");
    expect(result.code).not.toContain(".summon");
  });

  it("picks the candidate typeclass that actually has an instance, not just the first declared", () => {
    // A user-defined type, not a primitive — `hasPrimitiveOrInstance` treats
    // every typeclass as having an instance for a primitive, which would
    // mask this bug (any candidate would "pass"). Widget forces the
    // instance-in-scope check to actually run.
    const code = `
import { extend } from "@typesugar/typeclass";

interface Widget {
  id: number;
}

/** @typeclass */
interface NoInstance<A> {
  label(a: A): string;
}

/** @typeclass */
interface HasInstance<A> {
  label(a: A): string;
}

/** @impl("HasInstance<Widget>") */
const hasInstanceWidget = {
  label: (w: Widget) => \`widget \${w.id}\`,
};

declare const w: Widget;
export const r = extend(w).label();
`.trim();

    const result = transformCode(code, { fileName: "extend-instance-existence-check.ts" });
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(result.code).toContain("hasInstanceWidget.label(w)");
    expect(result.code).not.toContain(".summon");
  });

  describe("with an instance for a similar type only", () => {
    const code = (memo: string, extra = "") => `
import { extend } from "@typesugar/typeclass";
/** @typeclass */
interface Label<A> { label(a: A): string }
interface Note { text: string }
interface Memo { text: string; by?: string; ${memo} }
/** @impl Label<Note> */
const labelNote: Label<Note> = { label: (n) => n.text };
${extra}
declare const memo: Memo;
export const r = extend(memo).label();
`;
    const errorsOf = (source: string) =>
      transformCode(source, { fileName: "extend-near.ts" })
        .diagnostics.filter((d) => d.severity === "error")
        .map((d) => d.message);

    it("is one error that names the instance and the field", () => {
      const errors = errorsOf(code(""));
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain("TS9001");
      expect(errors[0]).toContain("`labelNote` is for Note, which has no `by`");
    });

    // TypeScript has an error for the call of a method that may be missing (TS2722).
    it("is the value's own method, where its type has one", () => {
      const source = code("label?(): string;");
      expect(errorsOf(source)).toEqual([]);
      expect(transformCode(source, { fileName: "extend-near.ts" }).code).toContain("memo.label()");
    });

    it.each([
      ["with no syntax activated", ""],
      ["with Eq's operators activated", `import "@typesugar/std/syntax/eq/ops";`],
    ])("the type's own @derive further down is used, %s", (_, activation) => {
      const { code: out, diagnostics } = transformCode(
        `${activation}
import { extend } from "@typesugar/typeclass";
import type { Eq } from "@typesugar/std";
interface Note { text: string }
/** @impl Eq<Note> */
const eqNote: Eq<Note> = { equals: (a, b) => a.text === b.text, notEquals: (a, b) => a.text !== b.text };
export const same = (a: Memo, b: Memo) => extend(a).equals(b);
/** @derive(Eq) */
interface Memo { text: string; by?: string }`,
        { fileName: "extend-above-derive.ts" }
      );
      expect(diagnostics.filter((d) => d.severity === "error").map((d) => d.message)).toEqual([]);
      expect(out).toContain("Memo.Eq.equals(a, b)");
    });

    it("is an error for an array too", () => {
      const errors = errorsOf(
        code("")
          .replaceAll("Label<Note>", "Label<Note[]>")
          .replace("n.text", '""')
          .replace("extend(memo)", "extend([memo])")
      );
      expect(errors).toEqual([expect.stringContaining("which holds Note, which has no `by`")]);
    });

    it("an extension of the file is used", () => {
      const own = `/** @extension */\nfunction label(m: Memo): string { return m.by ?? ""; }`;
      expect(errorsOf(code("", own))).toEqual([]);
      expect(transformCode(code("", own), { fileName: "extend-near.ts" }).code).toContain(
        "label(memo)"
      );
    });
  });
});
