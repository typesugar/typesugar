/**
 * Tests for .d.ts post-processing: `transformDtsContent` rewrites @opaque
 * interfaces to type aliases. (Consumer-side discovery of an `@opaque` type
 * in a published .d.ts is transformer-core's `.d.ts` type-rewrite provider:
 * see transformer-core's dts-opaque-discovery and
 * opaque-declaration-resolution tests.)
 */

import { describe, it, expect, vi } from "vitest";
import { transformDtsContent } from "../src/dts-transform.js";

// ============================================================================
// .d.ts post-processor
// ============================================================================

describe("transformDtsContent", () => {
  it("replaces @opaque interface with type alias", () => {
    const input = `
/** @opaque A | null */
export interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
  flatMap<B>(f: (a: A) => Option<B>): Option<B>;
  getOrElse(defaultValue: () => A): A;
}
`;

    const result = transformDtsContent("test.d.ts", input);

    expect(result.transformedCount).toBe(1);
    expect(result.transformedTypes).toEqual(["Option"]);
    expect(result.content).toContain("/** @opaque A | null */");
    expect(result.content).toContain("export type Option<A> = A | null;");
    expect(result.content).not.toContain("interface Option");
    expect(result.content).not.toContain("map<B>");
  });

  it("preserves companion function declarations", () => {
    const input = `
/** @opaque A | null */
export interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
}

export function Some<A>(value: A): Option<A>;
export const None: Option<never>;
export function map<A, B>(opt: Option<A>, f: (a: A) => B): Option<B>;
`;

    const result = transformDtsContent("test.d.ts", input);

    expect(result.content).toContain("export function Some<A>(value: A): Option<A>;");
    expect(result.content).toContain("export const None: Option<never>;");
    expect(result.content).toContain(
      "export function map<A, B>(opt: Option<A>, f: (a: A) => B): Option<B>;"
    );
  });

  it("handles multiple @opaque interfaces", () => {
    const input = `
/** @opaque A | null */
export interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
}

/** @opaque { _tag: 'Left'; left: E } | { _tag: 'Right'; right: A } */
export interface Either<E, A> {
  map<B>(f: (a: A) => B): Either<E, B>;
  flatMap<B>(f: (a: A) => Either<E, B>): Either<E, B>;
}
`;

    const result = transformDtsContent("test.d.ts", input);

    expect(result.transformedCount).toBe(2);
    expect(result.transformedTypes).toEqual(["Option", "Either"]);
    expect(result.content).toContain("export type Option<A> = A | null;");
    expect(result.content).toContain(
      "export type Either<E, A> = { _tag: 'Left'; left: E } | { _tag: 'Right'; right: A };"
    );
  });

  it("ignores interfaces without @opaque", () => {
    const input = `
export interface Functor<F> {
  map<A, B>(fa: F, f: (a: A) => B): F;
}
`;

    const result = transformDtsContent("test.d.ts", input);

    expect(result.transformedCount).toBe(0);
    expect(result.content).toBe(input);
  });

  it("preserves declare modifier", () => {
    const input = `
/** @opaque A | null */
export declare interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
}
`;

    const result = transformDtsContent("test.d.ts", input);

    expect(result.content).toContain("export declare type Option<A> = A | null;");
  });

  it("handles non-exported @opaque interface", () => {
    const input = `
/** @opaque A | null */
interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
}
`;

    const result = transformDtsContent("test.d.ts", input);

    expect(result.content).toContain("type Option<A> = A | null;");
    expect(result.content).not.toContain("export");
  });

  it("handles interface with no type parameters", () => {
    const input = `
/** @opaque string */
export interface Token {
  length: number;
}
`;

    const result = transformDtsContent("test.d.ts", input);

    expect(result.content).toContain("export type Token = string;");
  });

  it("preserves @opaque annotation in JSDoc with other tags", () => {
    const input = `
/**
 * Option data type — zero cost wrapper over A | null.
 *
 * @opaque A | null
 * @hkt
 */
export interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
}
`;

    const result = transformDtsContent("test.d.ts", input);

    expect(result.transformedCount).toBe(1);
    expect(result.content).toContain("@opaque A | null");
    expect(result.content).toContain("@hkt");
    expect(result.content).toContain("export type Option<A> = A | null;");
  });

  it("returns identical content when no @opaque types found", () => {
    const input = `
export type Foo = string;
export interface Bar { x: number; }
`;

    const result = transformDtsContent("test.d.ts", input);

    expect(result.transformedCount).toBe(0);
    expect(result.content).toBe(input);
  });

  it("handles multi-line @opaque type", () => {
    const input = `
/**
 * @opaque { readonly tag: "Some"; readonly value: A }
 *   | { readonly tag: "None" }
 */
export interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
}
`;
    const result = transformDtsContent("test.d.ts", input);
    expect(result.transformedCount).toBe(1);
    // The underlying type should be the full multi-line type joined
    expect(result.content).toContain("export type Option<A> =");
    expect(result.content).not.toContain("interface Option");
  });

  it("handles @opaque followed by other tags", () => {
    const input = `
/**
 * @opaque A | null
 * @since 1.0.0
 */
export interface Option<A> {
  map<B>(f: (a: A) => B): Option<B>;
}
`;
    const result = transformDtsContent("test.d.ts", input);
    expect(result.transformedCount).toBe(1);
    expect(result.content).toContain("export type Option<A> = A | null;");
  });

  it("handles constrained type parameters", () => {
    const input = `
/** @opaque A | null */
export interface Option<A extends object> {
  map<B>(f: (a: A) => B): Option<B>;
}
`;

    const result = transformDtsContent("test.d.ts", input);

    expect(result.content).toContain("export type Option<A extends object> = A | null;");
  });

  it("leaves a description out of the alias", () => {
    const alias = (tag: string): string =>
      transformDtsContent(
        "t.d.ts",
        `/** @opaque ${tag} */\nexport interface T {\n  a(): T;\n}\n`
      ).content.split("\n")[1]!;
    expect(alias("number - in metres")).toBe("export type T = number;");
    expect(alias("number The distance")).toBe("export type T = number;");
    expect(alias("{number}")).toBe("export type T = number;");
    expect(alias("{ metres: number } The distance")).toBe("export type T = { metres: number };");
  });

  it("takes JSDoc's braces off a type of any shape", () => {
    const alias = (tag: string): string =>
      transformDtsContent(
        "t.d.ts",
        `/** @opaque ${tag} */\nexport interface T {\n  a(): T;\n}\n`
      ).content.split("\n")[1]!;
    expect(alias("{A | null} the value")).toBe("export type T = A | null;");
    expect(alias("{{ metres: number }}")).toBe("export type T = { metres: number };");
    expect(alias("Date. A date")).toBe("export type T = Date;");
  });

  it("leaves an interface whose tag names no type, and says so", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const input = "/** @opaque = 3 */\nexport interface T {\n  a(): T;\n}\n";
    expect(transformDtsContent("t.d.ts", input).content).toBe(input);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("'T' stays an interface"));
    warn.mockRestore();
  });

  it("ignores a mention of the tag in prose", () => {
    const input = "/** Not an `@opaque number` type. */\nexport interface T {\n  a(): T;\n}\n";
    expect(transformDtsContent("t.d.ts", input).content).toBe(input);
  });
});
