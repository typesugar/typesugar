/**
 * PEP-052 Wave 1 — import-scoped operator activation (Gate G2).
 *
 * Operators rewrite ONLY when the using file's import graph activates a typeclass
 * (via a `@syntax-operators <TC>` marker import) AND an instance for the operand
 * type is resolvable from scope. No activation → native operator, untouched.
 */

import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import { transformCode } from "@typesugar/transformer/pipeline";

// No cache clearing needed: resolver/scanner caches are partitioned per ts.Program,
// and each transformCode call builds a fresh program — so reusing the same virtual
// paths with different content across tests can't leak.

/** Virtual filesystem over in-memory files for module resolution. */
function createVirtualFs(files: Record<string, string>) {
  const resolved: Record<string, string> = {};
  for (const [name, content] of Object.entries(files)) {
    resolved[path.resolve(name)] = content;
  }
  return {
    readFile: (f: string) => resolved[f] ?? ts.sys.readFile(f),
    fileExists: (f: string) => f in resolved || ts.sys.fileExists(f),
  };
}

// A small Eq library: the typeclass (with @op tags), an instance for Point, and
// the two activation-marker modules (methods tier and operators tier).
const EQ_LIB = `
/** @typeclass */
export interface Eq<A> {
  /** @op === */
  equals(a: A, b: A): boolean;
  /** @op !== */
  notEquals(a: A, b: A): boolean;
}

export interface Point { x: number; y: number; }

/** @instance */
export const eqPoint: Eq<Point> = {
  equals: (a, b) => a.x === b.x && a.y === b.y,
  notEquals: (a, b) => !(a.x === b.x && a.y === b.y),
};
`.trim();

// The marker re-exports the typeclass its tag names: activation is by declaration.
const EQ_OPS_MARKER = `/** @syntax-operators Eq */\nexport type { Eq } from "./eq-lib";\n`;

function project(consumer: string) {
  return createVirtualFs({
    "eq-lib.ts": EQ_LIB,
    "eq-ops.ts": EQ_OPS_MARKER,
    "consumer.ts": consumer,
  });
}

const extraRootFiles = [path.resolve("eq-lib.ts"), path.resolve("eq-ops.ts")];

describe("PEP-052 operator activation (G2)", () => {
  it("rewrites a === b when the operator marker is imported and an instance is in scope", () => {
    const consumer = `
import { Point, eqPoint } from "./eq-lib";
import "./eq-ops";

declare const a: Point;
declare const b: Point;
export const r = a === b;
`.trim();

    const vfs = project(consumer);
    const result = transformCode(consumer, {
      fileName: "consumer.ts",
      extraRootFiles,
      ...vfs,
    });

    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(result.code).not.toMatch(/a === b/);
    // The rewrite to eqPoint.equals(a, b) is then inlined to the instance's
    // body (same semantics: equals is `(a, b) => a.x === b.x && a.y === b.y`).
    expect(result.code).toMatch(/eqPoint\.equals\(a, b\)|a\.x === b\.x && a\.y === b\.y/);
  });

  it("leaves a === b native when no marker is imported (byte-for-byte unchanged)", () => {
    const consumer = `
import { Point, eqPoint } from "./eq-lib";

declare const a: Point;
declare const b: Point;
export const r = a === b;
`.trim();

    const vfs = project(consumer);
    const result = transformCode(consumer, {
      fileName: "consumer.ts",
      extraRootFiles,
      ...vfs,
    });

    expect(result.code).toContain("a === b");
    expect(result.code).not.toContain("eqPoint.equals");
  });

  it("reports an ambiguity error when two activated typeclasses map the operator for the type", () => {
    // A second typeclass `Same` also maps `===`, with its own instance for Point.
    const AMBIG_LIB = `
/** @typeclass */
export interface Same<A> {
  /** @op === */
  same(a: A, b: A): boolean;
}
export interface Point { x: number; y: number; }
/** @instance */
export const samePoint: Same<Point> = { same: (a, b) => a.x === b.x && a.y === b.y };
`.trim();
    const SAME_OPS_MARKER = `/** @syntax-operators Same */\nexport type { Same } from "./ambig-lib";\n`;

    const consumer = `
import { Point, eqPoint } from "./eq-lib";
import { samePoint } from "./ambig-lib";
import "./eq-ops";
import "./same-ops";

declare const a: Point;
declare const b: Point;
export const r = a === b;
`.trim();

    const vfs = createVirtualFs({
      "eq-lib.ts": EQ_LIB,
      "eq-ops.ts": EQ_OPS_MARKER,
      "ambig-lib.ts": AMBIG_LIB,
      "same-ops.ts": SAME_OPS_MARKER,
      "consumer.ts": consumer,
    });
    const result = transformCode(consumer, {
      fileName: "consumer.ts",
      extraRootFiles: [
        path.resolve("eq-lib.ts"),
        path.resolve("eq-ops.ts"),
        path.resolve("ambig-lib.ts"),
        path.resolve("same-ops.ts"),
      ],
      ...vfs,
    });

    const ambiguity = result.diagnostics.find((d) => /[Aa]mbiguous/.test(d.message));
    expect(ambiguity).toBeDefined();
  });

  it("activates a same-file typeclass regardless of declaration order (hoisting)", () => {
    // The `a === b` usage appears BEFORE the @typeclass interface + instance.
    // Activation is computed in the pre-scan, so it must not depend on visit order.
    const consumer = `
declare const a: Point;
declare const b: Point;
export const r = a === b;

/** @typeclass */
interface Eq<A> {
  /** @op === */
  equals(a: A, b: A): boolean;
}
interface Point { x: number; y: number; }
/** @impl Eq<Point> */
const eqPoint: Eq<Point> = { equals: (a, b) => a.x === b.x && a.y === b.y };
`.trim();

    const vfs = createVirtualFs({ "consumer.ts": consumer });
    const result = transformCode(consumer, { fileName: "consumer.ts", ...vfs });

    expect(result.code).not.toMatch(/a === b/);
    // The rewrite to eqPoint.equals(a, b) is then inlined to the instance's
    // body (same semantics: equals is `(a, b) => a.x === b.x && a.y === b.y`).
    expect(result.code).toMatch(/eqPoint\.equals\(a, b\)|a\.x === b\.x && a\.y === b\.y/);
  });

  it("keeps two same-named typeclasses apart: the activated one's method is called", () => {
    // Two `@typeclass interface Eq` declarations both map `===` but to different
    // method names (equals vs isSame). The marker activates libB's by
    // declaration (PEP-060 item 13), so `===` calls libB's `isSame`, never
    // libA's `equals`.
    const libA = `
/** @typeclass */
export interface Eq<A> {
  /** @op === */
  equals(a: A, b: A): boolean;
}
`.trim();
    const libB = `
/** @typeclass */
export interface Eq<A> {
  /** @op === */
  isSame(a: A, b: A): boolean;
}
export interface Point { x: number; y: number; }
/** @instance */
export const eqPoint: Eq<Point> = { isSame: (a, b) => a.x === b.x };
`.trim();
    const consumer = `
import { Point, eqPoint } from "./libB";
import "./libB-ops";

declare const a: Point;
declare const b: Point;
export const r = a === b;
`.trim();
    const vfs = createVirtualFs({
      "libA.ts": libA,
      "libB.ts": libB,
      "libB-ops.ts": `/** @syntax-operators Eq */\nexport const __m = true;\nexport type { Eq } from "./libB";\n`,
      "consumer.ts": consumer,
    });
    const result = transformCode(consumer, {
      fileName: "consumer.ts",
      extraRootFiles: ["libA.ts", "libB.ts", "libB-ops.ts"].map((f) => path.resolve(f)),
      ...vfs,
    });
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    // libB's method (or its inlined body), never libA's `equals`.
    expect(result.code).toMatch(/eqPoint\.isSame\(a, b\)|a\.x === b\.x/);
    expect(result.code).not.toContain(".equals(");
  });

  // PEP-060 item 13: a marker's tag names a typeclass by declaration, resolved
  // in the marker module. On main the tag was a bare name, matched by name.
  it("a marker whose tag names no type in its module activates nothing, with a warning", () => {
    const consumer = `
import { Point, eqPoint } from "./eq-lib";
import "./bare-ops";

declare const a: Point;
declare const b: Point;
export const r = a === b;
`.trim();
    const vfs = createVirtualFs({
      "eq-lib.ts": EQ_LIB,
      "bare-ops.ts": `/** @syntax-operators Eq */\nexport const __marker = true;\n`,
      "consumer.ts": consumer,
    });
    const result = transformCode(consumer, {
      fileName: "consumer.ts",
      extraRootFiles: [path.resolve("eq-lib.ts"), path.resolve("bare-ops.ts")],
      ...vfs,
    });
    expect(result.code).toContain("a === b");
    const warnings = result.diagnostics.filter((d) => d.severity === "warning");
    expect(warnings.map((d) => d.message).join("\n")).toMatch(
      /@syntax-operators Eq tag of '\.\/bare-ops' activates nothing/
    );
  });

  it("activates the typeclass a marker re-exports under another name, through a barrel", () => {
    const consumer = `
import { Point, eqPoint } from "./eq-lib";
import "./renamed-ops";

declare const a: Point;
declare const b: Point;
export const r = a === b;
`.trim();
    const vfs = createVirtualFs({
      "eq-lib.ts": EQ_LIB,
      "barrel.ts": `export type { Eq as Equal } from "./eq-lib";\n`,
      "renamed-ops.ts": `/** @syntax-operators Equal */\nexport type { Equal } from "./barrel";\n`,
      "consumer.ts": consumer,
    });
    const result = transformCode(consumer, {
      fileName: "consumer.ts",
      extraRootFiles: ["eq-lib.ts", "barrel.ts", "renamed-ops.ts"].map((f) => path.resolve(f)),
      ...vfs,
    });
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(result.code).not.toMatch(/a === b/);
    expect(result.code).toMatch(/eqPoint\.equals\(a, b\)|a\.x === b\.x && a\.y === b\.y/);
  });

  // Review of PEP-060 item 13: the tag's name resolved through `resolveName`
  // fell through to lib.dom's `Range`, so nothing was activated, no warning
  // fired, and TS9804 suggested the marker the file already imports.
  it("a marker re-exporting a typeclass named like a lib global activates it", () => {
    const consumer = `
import { Span, rangeSpan } from "./range-lib";
import "./range-ops";

declare const a: Span;
declare const b: Span;
export const r = a === b;
`.trim();
    const vfs = createVirtualFs({
      "range-lib.ts": `
/** @typeclass */
export interface Range<A> {
  /** @op === */
  same(a: A, b: A): boolean;
}
export interface Span { lo: number; hi: number; }
/** @instance */
export const rangeSpan: Range<Span> = { same: (a, b) => a.lo === b.lo && a.hi === b.hi };
`.trim(),
      "range-ops.ts": `/** @syntax-operators Range */\nexport const __m = true;\nexport type { Range } from "./range-lib";\n`,
      "consumer.ts": consumer,
    });
    const result = transformCode(consumer, {
      fileName: "consumer.ts",
      extraRootFiles: [path.resolve("range-lib.ts"), path.resolve("range-ops.ts")],
      ...vfs,
    });
    expect(result.diagnostics.map((d) => d.message)).toEqual([]);
    expect(result.code).not.toMatch(/a === b/);
    expect(result.code).toMatch(/rangeSpan\.same\(a, b\)|a\.lo === b\.lo && a\.hi === b\.hi/);
  });

  it("falls back to native when activated but no instance for the operand type", () => {
    const consumer = `
import "./eq-ops";

interface Other { z: number; }
declare const a: Other;
declare const b: Other;
export const r = a === b;
`.trim();

    const vfs = project(consumer);
    const result = transformCode(consumer, {
      fileName: "consumer.ts",
      extraRootFiles,
      ...vfs,
    });

    expect(result.code).toContain("a === b");
  });
});
