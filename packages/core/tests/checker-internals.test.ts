/**
 * The one module that reads the checker's internals (PEP-072): each question
 * against a real program, and no other file asking behind its back.
 */

import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import {
  arrayTypeOf,
  booleanLiteralValue,
  isComputedReadonly,
  isErrorType,
  isMissingMarker,
  isShortCircuitUndefined,
  linkedType,
  hasUnknownKeys,
  mappedTypeConstraint,
  symbolOfPrintedName,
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
  declare const boxed: { user: User | null } | undefined;
  const name = boxed?.user.name;
  type Marker = intrinsic;
  declare const marker: Marker;
  declare const optional: { gone?: string };
  function generic<T>(partial: Partial<T>, renamed: { [K in keyof T as "a"]: T[K] }) {}
`;

const file = ts.createSourceFile("/t.ts", SOURCE, ts.ScriptTarget.ES2022, true);
const base = ts.createCompilerHost({});
const program = ts.createProgram(
  ["/t.ts"],
  { strict: true, exactOptionalPropertyTypes: true, target: ts.ScriptTarget.ES2022 },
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
    expect(isErrorType(typeOf("marker"))).toBe(true);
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

  it("takes a short circuit's undefined out of a type, and leaves a declared null in", () => {
    const link = find(ts.isPropertyAccessExpression, "boxed?.user.name");
    const user = checker.getTypeAtLocation(link.expression);
    expect(checker.typeToString(linkedType(checker, link, user))).toBe("User | null");
  });

  it("tells an absent property from one that is undefined", () => {
    const gone = checker.getTypeOfSymbol(field("gone", "optional"));
    const markers = (gone.isUnion() ? gone.types : [gone]).filter((t) =>
      isMissingMarker(checker, t)
    );
    expect(markers).toHaveLength(1);
    expect(isShortCircuitUndefined(checker, markers[0])).toBe(false);
    expect(isMissingMarker(checker, checker.getUndefinedType())).toBe(false);
  });

  it("knows what a mapped type maps over, and whether its keys are known", () => {
    const [partial, renamed] = ["partial", "renamed"].map(typeOf);
    const text = (type: ts.Type | undefined) => type && checker.typeToString(type);
    expect(text(mappedTypeConstraint(partial))).toBe("keyof T");
    expect(hasUnknownKeys(checker, partial)).toBe(true);
    expect(text(mappedTypeConstraint(renamed))).toBe("keyof T");
    expect(hasUnknownKeys(checker, renamed)).toBe(true);
    expect(mappedTypeConstraint(typeOf("plain"))).toBeUndefined();
    expect(hasUnknownKeys(checker, typeOf("plain"))).toBe(false);
  });

  it("makes array types", () => {
    expect(checker.typeToString(arrayTypeOf(checker, checker.getNumberType())!)).toBe("number[]");
  });

  it("knows what a printed name stands for, and nothing of a written one", () => {
    const printed = checker.typeToTypeNode(typeOf("plain"), undefined, undefined)!;
    const name = (printed as ts.TypeReferenceNode).typeName as ts.Identifier;
    expect(symbolOfPrintedName(name)).toBe(typeOf("plain").getSymbol());
    expect(symbolOfPrintedName(ts.factory.createIdentifier("User"))).toBeUndefined();
  });
});

describe("where checker internals are read", () => {
  // The internals above, and near ones of the same kind. Not a proof: an internal
  // that isn't listed, or is read through an `any`-typed string key, gets past.
  const INTERNAL = new Set(
    (
      "intrinsicName debugIntrinsicName checkFlags getCheckFlags getSymbolLinks " +
      "constraintType templateType getIndexType createArrayType getUnionType " +
      "getIntersectionType instantiateType resolvedTypeArguments immediateBaseConstraint"
    ).split(" ")
  );
  // Ordinary names, internal only where a cast declares them on a type or a node.
  const INTERNAL_IN_CAST = new Set(["symbol", "id", "links", "mapper", "nameType"]);
  const packages = fileURLToPath(new URL("../..", import.meta.url));

  function* sources(dir: string): Generator<string> {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) yield* sources(path);
      else if (/\.tsx?$/.test(entry.name) && !/\.(test|d)\.tsx?$/.test(entry.name)) yield path;
    }
  }

  /** The internals `text` reads: `x.name`, `x["name"]`, `{ name } = x`, or a type that declares it. */
  function internalsIn(text: string): string[] {
    const found: string[] = [];
    const source = ts.createSourceFile("f.tsx", text, ts.ScriptTarget.Latest, true);
    const named = (name: ts.Node | undefined): string =>
      name && (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) ? name.text : "";
    const visit = (n: ts.Node): void => {
      let name = "";
      if (ts.isPropertyAccessExpression(n)) name = named(n.name);
      else if (ts.isElementAccessExpression(n)) name = named(n.argumentExpression);
      else if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent))
        name = named(n.propertyName ?? n.name);
      else if (ts.isPropertySignature(n) || ts.isMethodSignature(n)) {
        name = named(n.name);
        const cast = ts.findAncestor(n, (a) => !ts.isTypeNode(a) && !ts.isTypeElement(a))!;
        if (ts.isAsExpression(cast) && INTERNAL_IN_CAST.has(name)) found.push(name);
      }
      if (INTERNAL.has(name)) found.push(name);
      ts.forEachChild(n, visit);
    };
    visit(source);
    return found;
  }

  it("sees each way of reading one, and not a mention", () => {
    expect(internalsIn("t.intrinsicName")).toEqual(["intrinsicName"]);
    expect(internalsIn('t["checkFlags"]')).toEqual(["checkFlags"]);
    expect(internalsIn("const { constraintType: c } = t")).toEqual(["constraintType"]);
    expect(internalsIn("(t as { id?: number }).id")).toEqual(["id"]);
    expect(internalsIn("(t as ts.Type & { symbol?: S }).symbol")).toEqual(["symbol"]);
    expect(internalsIn('// links\nconst links = "mapper"; t.id; t.symbol;')).toEqual([]);
  });

  it("is checker-internals.ts only", () => {
    const files = readdirSync(packages)
      .map((name) => join(packages, name, "src"))
      .filter((src) => existsSync(src))
      .flatMap((src) => [...sources(src)]);
    expect(files.length).toBeGreaterThan(300);
    // Parsing every file is slow; most don't have any of the names.
    const mention = new RegExp(
      `\\b(${[...INTERNAL].join("|")})\\b|\\{[^}]*\\b(${[...INTERNAL_IN_CAST].join("|")})\\?`
    );
    const reading = files.flatMap((path) => {
      const text = readFileSync(path, "utf8");
      const found = mention.test(text) ? internalsIn(text) : [];
      const file = relative(packages, path).split(sep).join("/");
      return found.length ? [`${file}: ${[...new Set(found)].join(", ")}`] : [];
    });
    // `project-checker` has internals of its own, for this module to read (PEP-072 Wave 2).
    const elsewhere = reading.filter((r) => !r.startsWith("transformer/src/project-checker/"));
    expect(elsewhere).toEqual([expect.stringMatching(/^core\/src\/checker-internals\.ts:/)]);
  });
});
