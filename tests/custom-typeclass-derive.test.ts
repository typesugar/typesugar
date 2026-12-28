/**
 * Wave 2D: Standalone typeclass with auto-derivation via GenericDerivation.
 *
 * Verifies that an external typeclass (not a builtin) can:
 * 1. Register a GenericDerivation strategy
 * 2. Work with @derive just like builtin typeclasses
 * 3. Write a syntax tree, and find its fields' instances with writeFieldInstance
 *
 * This proves the framework is general — no special-casing of builtin names.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as path from "path";
import type * as ts from "typescript";
import { packageNameOfFile } from "@typesugar/core";
import { transformCode } from "@typesugar/transformer/pipeline";
import {
  makePrimitiveChecker,
  registerGenericDerivation,
  writeFieldInstance,
  type FieldInstances,
} from "@typesugar/macros";

// ============================================================================
// Custom Typeclass: Pretty — a non-builtin typeclass for testing
// ============================================================================

/**
 * Register a "Pretty" typeclass derivation using the same framework
 * that builtins use.  This simulates what an external library would do.
 */
/**
 * The snippets declare `Pretty` in `test.ts`, so it is that file's package's
 * `Pretty` (PEP-060 item 13: a strategy applies to a typeclass by the module
 * that declares it). A library registers under its own package name.
 */
const PRETTY = { module: packageNameOfFile(path.resolve("test.ts"))!, name: "Pretty" };

function registerPrettyTypeclass() {
  registerGenericDerivation(PRETTY, {
    typeclassName: "Pretty",
    fieldTypeclass: PRETTY,

    hasFieldInstance: makePrimitiveChecker(new Set(["number", "string", "boolean"])),

    deriveProduct(_ctx, typeName, meta) {
      if (!meta.fieldNames || !meta.fieldTypes) return null;

      const parts = meta.fieldNames.map((name, i) => {
        const ft = meta.fieldTypes![i];
        switch (ft) {
          case "number":
            return `\`${name}=\${String(a.${name})}\``;
          case "string":
            return `\`${name}="\${a.${name}}"\``;
          case "boolean":
            return `\`${name}=\${a.${name} ? "yes" : "no"}\``;
          default:
            return null;
        }
      });

      if (parts.some((p) => p === null)) return null;

      return `({ pretty: (a: ${typeName}) => \`<${typeName} \${[${parts.join(", ")}].join(" ")}>\` })`;
    },
  });
}

// ============================================================================
// Tests
// ============================================================================

// Each snippet declares the typeclass it derives, as a user's file does (or
// imports it): a JSDoc @derive applies only to a name the file binds.
describe("custom typeclass @derive via GenericDerivation", () => {
  beforeEach(() => {
    registerPrettyTypeclass();
  });

  it("@derive(Pretty) generates companion namespace for product type", () => {
    const code = `
interface Pretty<A> { pretty(a: A): string }
/** @derive(Pretty) */
interface Widget { name: string; count: number; }
    `.trim();

    const result = transformCode(code, { fileName: "test.ts" });

    expect(result.changed).toBe(true);
    // Should generate a companion namespace, same as builtins
    expect(result.code).toContain("namespace Widget");
    // Should contain the Pretty property inside the namespace
    expect(result.code).toContain("Pretty");
    // Should contain the pretty method
    expect(result.code).toContain("pretty");
  });

  it("generated Pretty instance produces correct output shape", () => {
    const code = `
interface Pretty<A> { pretty(a: A): string }
/** @derive(Pretty) */
interface Config { host: string; port: number; }
    `.trim();

    const result = transformCode(code, { fileName: "test.ts" });

    expect(result.changed).toBe(true);
    // Should be in a companion namespace, same as builtins
    expect(result.code).toContain("namespace Config");
    expect(result.code).toContain("Pretty");
    // Should reference field names in generated code
    expect(result.code).toContain("host");
    expect(result.code).toContain("port");
  });

  it("@derive(Pretty) alongside builtin @derive(Eq) both work", () => {
    const code = `
import type { Eq } from "typesugar";
interface Pretty<A> { pretty(a: A): string }
/** @derive(Pretty, Eq) */
interface Pair { x: number; y: number; }
    `.trim();

    const result = transformCode(code, { fileName: "test.ts" });

    expect(result.changed).toBe(true);
    // Both typeclasses produce companion namespaces
    expect(result.code).toContain("namespace Pair");
    expect(result.code).toContain("Pretty");
    expect(result.code).toContain("Eq");
  });

  it("implicit() for `this` keeps the functions as the derivation wrote them", () => {
    registerGenericDerivation(PRETTY, {
      typeclassName: "Pretty",
      fieldTypeclass: PRETTY,
      hasFieldInstance: () => true,
      deriveProduct: (_ctx, typeName) =>
        `({ pretty(a: ${typeName}) { return a.name + arguments.length; } })`,
    });
    const code = `
import { implicit } from "typesugar";
/** @typeclass */
interface Pretty<A> { pretty(a: A): string }
const text = <A>(a: A, P: Pretty<A> = implicit()): string => P.pretty(a);
class Widget { name = "w"; text(): string { return text(this); } }
    `.trim();

    const result = transformCode(code, { fileName: "test.ts" });

    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(result.code).toMatch(/pretty\(a: this\) \{/);
  });

  it("@derive(Pretty) fails gracefully for unsupported field types", () => {
    const code = `
interface Pretty<A> { pretty(a: A): string }
/** @derive(Pretty) */
interface Complex { data: Map<string, number>; }
    `.trim();

    // Map is not in the primitive checker, so derivation should fail
    // but should not crash — the error is reported via diagnostics
    const result = transformCode(code, { fileName: "test.ts" });

    // Should not contain a prettyComplex since Map is unsupported
    // (the GenericDerivation returns null for unsupported field types)
    expect(result.code).not.toContain("prettyComplex");
  });
});

describe("a strategy that writes a syntax tree", () => {
  const here = (name: string) => ({ module: PRETTY.module, name });

  /** `Row` needs a `Cell` for each field: `{ cells: [cellMoney, orNull(cellMoney)] }`. */
  registerGenericDerivation(here("Row"), {
    typeclassName: "Row",
    fieldTypeclass: null,
    hasFieldInstance: () => true,
    deriveProduct(ctx, _typeName, meta, { type, typeNode }) {
      const f = ctx.factory;
      const cells: FieldInstances = {
        typeclass: here("Cell"),
        alsoFrom: here("Both"),
        makeFrom: ({ type }) => {
          const rest = ctx.typeChecker.getNonNullableType(type);
          const make = (cell: ts.Expression) =>
            f.createCallExpression(f.createIdentifier("orNull"), undefined, [cell]);
          return rest === type ? undefined : { type: rest, make };
        },
      };
      const all = meta.fieldNames!.map((name) => {
        const field = ctx.typeChecker.getTypeOfSymbol(type.getProperty(name)!);
        return writeFieldInstance(ctx, cells, name, field);
      });
      const list = f.createArrayLiteralExpression(all);
      return f.createObjectLiteralExpression([
        f.createPropertyAssignment("cells", list),
        f.createPropertyAssignment(
          "of",
          f.createAsExpression(f.createNull(), f.createUnionTypeNode([typeNode()]))
        ),
      ]);
    },
  });

  const derive = (fields: string, instances: string, after = "") => {
    const code = `
interface Row<A> { cells: unknown[]; of: A }
interface Cell<A> { show(a: A): string }
interface Both<A> extends Cell<A> { read(s: string): A }
declare function orNull<A>(cell: Cell<A>): Cell<A | null>;
class Money { cents = 1 }
class Point { x = 1 }
${instances}
/** @derive(Row) */
interface Order { ${fields} }
${after}`;
    const { code: out, diagnostics } = transformCode(code, {
      fileName: "test.ts",
      compilerOptions: { strict: true },
    });
    const errors = diagnostics.filter((d) => d.severity === "error").map((d) => d.message);
    return { code: out, errors };
  };
  const cell = "/** @impl */ const cellMoney: Cell<Money> = { show: String };";
  const both = (name: string, type: string) =>
    `/** @impl */ const ${name}: Both<${type}> = { show: String, read: () => new ${type}() };`;
  const list = "/** @impl */ declare function cells<A>(one: Cell<A>): Cell<A[]>;";

  it("gets each field's instance as summon finds it, and what to do where none fits", () => {
    const { code, errors } = derive(
      "price: Money; off: Money | null; at: Point; all: (Point | null)[]",
      [cell, both("bothMoney", "Money"), both("bothPoint", "Point"), list].join("\n")
    );
    expect(errors).toEqual([]);
    expect(code).toMatch(
      /cells: \[cellMoney, orNull\(cellMoney\), bothPoint, \(\w+ \?\?= cells\(.*\)\)\]/
    );
    expect(code).toContain("null as Order");
  });

  it.each([
    ["is missing", "price: Money", "", /Row.*Order[^]*Cell<Money>/],
    [
      "is missing, for the part that isn't null",
      "at: Point | null",
      cell,
      /Row.*Order[^]*Cell<Point>/,
    ],
    ["comes later", "price: Money", "", /Row.*Order[^]*cellMoney/, cell],
    ["ties", "price: Money", `${cell}\n${cell.replace("cellMoney", "other")}`, /Cell<Money>/],
    [
      "ties for the other typeclass",
      "at: Point",
      `${both("a", "Point")}\n${both("b", "Point")}`,
      /Both<Point>/,
    ],
  ])("reports a field whose instance %s", (_, fields, instances, message, after = "") => {
    const { errors } = derive(fields, instances, after);
    expect(errors).toEqual([expect.stringMatching(message)]);
  });
});
