/**
 * The one module that reads the checker's internals (PEP-072): each question
 * against a real program, and no other file asking behind its back.
 */

import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import {
  arrayTypeOf,
  booleanLiteralValue,
  isComputedReadonly,
  isErrorType,
  isShortCircuitUndefined,
  mappedTypeConstraint,
  mappedTypeKeys,
  typeArgumentsOfCall,
} from "@typesugar/core";

const SOURCE = `
  declare const missing: Missing;
  declare const written: any;
  declare const yes: true;
  declare const no: false;
  declare const either: boolean;
  interface User { name: string; readonly id: number; }
  declare const plain: User;
  declare const frozen: Readonly<User>;
  declare const thawed: { -readonly [K in keyof User]: User[K] };
  const constant = { a: 1 } as const;
  declare const maybe: { inner: { value: undefined } } | undefined;
  const chain = maybe?.inner.value;
  function generic<T>(partial: Partial<T>, renamed: { [K in keyof T as "a"]: T[K] }) {}
  declare function pair<A, B>(a: A, b: B): [A, B];
  const called = pair(1, "x");
`;

const file = ts.createSourceFile("/t.ts", SOURCE, ts.ScriptTarget.ES2022, true);
const base = ts.createCompilerHost({});
const program = ts.createProgram(
  ["/t.ts"],
  { strict: true, target: ts.ScriptTarget.ES2022 },
  {
    ...base,
    getSourceFile: (name, options) => (name === "/t.ts" ? file : base.getSourceFile(name, options)),
  }
);
const checker = program.getTypeChecker();

function find<T extends ts.Node>(test: (node: ts.Node) => node is T, text: string): T {
  let found: T | undefined;
  const visit = (node: ts.Node): void => {
    if (!found && test(node) && node.getText(file) === text) found = node;
    if (!found) ts.forEachChild(node, visit);
  };
  visit(file);
  if (!found) throw new Error(`nothing in the source reads ${text}`);
  return found;
}
const typeOf = (name: string): ts.Type => checker.getTypeAtLocation(find(ts.isIdentifier, name));
const field = (name: string, of: string): ts.Symbol => typeOf(of).getProperty(name)!;

describe("what the checker's public API doesn't tell", () => {
  it("tells an unresolved type from a written any", () => {
    expect(isErrorType(typeOf("missing"))).toBe(true);
    expect(isErrorType(typeOf("written"))).toBe(false);
    expect(isErrorType(typeOf("yes"))).toBe(false);
  });

  it("reads the value of a boolean literal type", () => {
    expect(["yes", "no", "either", "written"].map((n) => booleanLiteralValue(typeOf(n)))).toEqual([
      true,
      false,
      undefined,
      undefined,
    ]);
  });

  it("finds the readonly a type computes, not the one a declaration says", () => {
    expect(isComputedReadonly(field("name", "frozen"))).toBe(true);
    expect(isComputedReadonly(field("a", "constant"))).toBe(true);
    expect(isComputedReadonly(field("id", "thawed"))).toBe(false);
    expect(isComputedReadonly(field("id", "plain"))).toBe(false);
  });

  it("tells a chain's short circuit from a declared undefined", () => {
    const inChain = checker.getTypeAtLocation(find(ts.isPropertyAccessExpression, "maybe?.inner"));
    const parts = inChain.isUnion() ? inChain.types : [inChain];
    expect(parts.some((t) => isShortCircuitUndefined(checker, t))).toBe(true);
    expect(isShortCircuitUndefined(checker, checker.getUndefinedType())).toBe(false);
    expect(isShortCircuitUndefined(checker, typeOf("written"))).toBe(false);
  });

  it("gives a mapped type's keys, without and with its as clause", () => {
    const [partial, renamed] = ["partial", "renamed"].map(typeOf);
    const text = (type: ts.Type | undefined) => type && checker.typeToString(type);
    expect(text(mappedTypeConstraint(partial))).toBe("keyof T");
    expect(text(mappedTypeKeys(checker, partial))).toBe("keyof T");
    expect(text(mappedTypeConstraint(renamed))).toBe("keyof T");
    expect(text(mappedTypeKeys(checker, renamed))).toBe('keyof { [K in keyof T as "a"]: T[K]; }');
    expect(mappedTypeConstraint(typeOf("plain"))).toBeUndefined();
    expect(mappedTypeKeys(checker, typeOf("plain"))).toBeUndefined();
  });

  it("gives the type arguments a call inferred, and makes array types", () => {
    const signature = checker.getResolvedSignature(find(ts.isCallExpression, 'pair(1, "x")'))!;
    const given = typeArgumentsOfCall(checker, signature)!;
    expect(given.map((t) => checker.typeToString(t))).toEqual(["number", "string"]);
    expect(checker.typeToString(arrayTypeOf(checker, given[0])!)).toBe("number[]");
  });
});

describe("where checker internals are read", () => {
  // The names of the internals above, and near ones of the same kind.
  const INTERNAL =
    /\b(intrinsicName|debugIntrinsicName|checkFlags|getCheckFlags|constraintType|createArrayType|getIndexType|getTypeArgumentsForResolvedSignature|getSymbolLinks|getUnionType|instantiateType)\b/;
  const packages = fileURLToPath(new URL("../..", import.meta.url));

  function* sources(dir: string): Generator<string> {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) yield* sources(path);
      else if (/\.tsx?$/.test(entry.name) && !/\.(test|d)\.tsx?$/.test(entry.name)) yield path;
    }
  }

  it("is checker-internals.ts only", () => {
    const readers = readdirSync(packages).flatMap((name) => {
      try {
        return [...sources(join(packages, name, "src"))];
      } catch {
        return []; // a package without sources
      }
    });
    expect(readers.length).toBeGreaterThan(300);
    const reading = readers
      .filter((path) => INTERNAL.test(readFileSync(path, "utf8")))
      .map((path) => relative(packages, path).split(sep).join("/"));
    expect(reading).toEqual(["core/src/checker-internals.ts"]);
  });
});
