/**
 * Tests for reflect.ts — Compile-time reflection macros.
 *
 * Covers:
 * - reflectAttribute: interface, class, type-alias product, type-alias sum
 *   (union), empty interface. Verifies the emitted nodes include the original
 *   declaration plus a `__<Name>_meta__` const whose initialiser is an object
 *   literal with `name`/`kind`/`fields`/`methods`/`typeParameters`.
 * - typeInfoMacro expression form: drives the macro against `typeInfo<T>()`
 *   calls embedded in real source. Verifies the returned expression is an
 *   ObjectLiteralExpression with `name`, `kind`, and `fields` properties.
 * - Edge cases: type parameters appear in `typeParameters` array, methods
 *   carry optional-parameter info, readonly fields are marked readonly,
 *   missing type argument on `typeInfo<>()` reports a diagnostic and returns
 *   the original call expression unchanged.
 *
 * All assertions are structural — using ts.is* predicates and walking the
 * factory-built nodes rather than comparing printed strings.
 */

import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { createMacroContext, type MacroContext } from "@typesugar/core";
import { reflectAttribute, typeInfoMacro, fieldNamesMacro, type TypeInfo } from "./reflect.js";
import { typeInfo as typeInfoStub } from "./runtime-stubs.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createProgramFromSource(source: string): {
  program: ts.Program;
  sourceFile: ts.SourceFile;
  cleanup: () => void;
} {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "reflect-test-"));
  const filePath = path.join(tmpDir, "test.ts");
  fs.writeFileSync(filePath, source);

  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
  };

  const host = ts.createCompilerHost(options);
  const program = ts.createProgram([filePath], options, host);
  const sourceFile = program.getSourceFile(filePath)!;

  return {
    program,
    sourceFile,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

/**
 * Run the `reflectAttribute` macro against the first declaration in `source`
 * matched by `pick`. Returns the emitted nodes and any diagnostics.
 */
function runReflectAttribute(
  source: string,
  pick: (sf: ts.SourceFile) => ts.Declaration | undefined
): {
  nodes: ts.Node[];
  diagnostics: ReturnType<ReturnType<typeof createMacroContext>["getDiagnostics"]>;
} {
  const { program, sourceFile, cleanup } = createProgramFromSource(source);
  try {
    const target = pick(sourceFile);
    if (!target) throw new Error("reflect-test: target declaration not found");

    let nodes: ts.Node[] = [];
    let diagnostics: ReturnType<ReturnType<typeof createMacroContext>["getDiagnostics"]> = [];

    const factory: ts.TransformerFactory<ts.SourceFile> = (transformContext) => {
      const ctx = createMacroContext(program, sourceFile, transformContext);
      const decorator = ts.factory.createDecorator(ts.factory.createIdentifier("reflect"));
      const out = reflectAttribute.expand(ctx, decorator, target, []);
      nodes = Array.isArray(out) ? out : [out];
      diagnostics = ctx.getDiagnostics();
      return (sf) => sf;
    };

    ts.transform(sourceFile, [factory]);
    return { nodes, diagnostics };
  } finally {
    cleanup();
  }
}

/**
 * Run the `typeInfoMacro` expression macro against the first matching call
 * expression in `source`. The source should declare a stub `typeInfo` so the
 * call is parseable.
 */
function runTypeInfoMacro(
  source: string,
  findCall: (sf: ts.SourceFile) => ts.CallExpression
): {
  expanded: ts.Expression;
  diagnostics: ReturnType<ReturnType<typeof createMacroContext>["getDiagnostics"]>;
} {
  const { program, sourceFile, cleanup } = createProgramFromSource(source);
  try {
    let expanded: ts.Expression = ts.factory.createVoidZero();
    let diagnostics: ReturnType<ReturnType<typeof createMacroContext>["getDiagnostics"]> = [];

    const factory: ts.TransformerFactory<ts.SourceFile> = (transformContext) => {
      const ctx: MacroContext = createMacroContext(program, sourceFile, transformContext);
      const call = findCall(sourceFile);
      expanded = typeInfoMacro.expand(ctx, call, call.arguments);
      diagnostics = ctx.getDiagnostics();
      return (sf) => sf;
    };

    ts.transform(sourceFile, [factory]);
    return { expanded, diagnostics };
  } finally {
    cleanup();
  }
}

/** Walk a node tree returning the first descendant satisfying `pred`. */
function findFirst<T extends ts.Node>(root: ts.Node, pred: (n: ts.Node) => n is T): T {
  let found: T | undefined;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (pred(n)) {
      found = n;
      return;
    }
    n.forEachChild(visit);
  };
  visit(root);
  if (!found) throw new Error("findFirst: no matching node");
  return found;
}

/** Read a string-literal property value from an object literal expression. */
function getStringProp(obj: ts.ObjectLiteralExpression, name: string): string | undefined {
  for (const prop of obj.properties) {
    if (
      ts.isPropertyAssignment(prop) &&
      ts.isIdentifier(prop.name) &&
      prop.name.text === name &&
      ts.isStringLiteral(prop.initializer)
    ) {
      return prop.initializer.text;
    }
  }
  return undefined;
}

/** Read the array-literal expression at property `name` on an object literal. */
function getArrayProp(
  obj: ts.ObjectLiteralExpression,
  name: string
): ts.ArrayLiteralExpression | undefined {
  for (const prop of obj.properties) {
    if (
      ts.isPropertyAssignment(prop) &&
      ts.isIdentifier(prop.name) &&
      prop.name.text === name &&
      ts.isArrayLiteralExpression(prop.initializer)
    ) {
      return prop.initializer;
    }
  }
  return undefined;
}

/** Read a boolean property (factory.createTrue/False) from an object literal. */
function getBoolProp(obj: ts.ObjectLiteralExpression, name: string): boolean | undefined {
  for (const prop of obj.properties) {
    if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === name) {
      if (prop.initializer.kind === ts.SyntaxKind.TrueKeyword) return true;
      if (prop.initializer.kind === ts.SyntaxKind.FalseKeyword) return false;
    }
  }
  return undefined;
}

/** Extract the initialiser object-literal from the emitted `__X_meta__` const. */
function getMetaObject(nodes: readonly ts.Node[]): ts.ObjectLiteralExpression {
  expect(nodes.length).toBeGreaterThanOrEqual(2);
  const last = nodes[nodes.length - 1];
  if (!ts.isVariableStatement(last)) {
    throw new Error("Expected last emitted node to be a VariableStatement (meta const)");
  }
  const decl = last.declarationList.declarations[0];
  if (!decl.initializer || !ts.isObjectLiteralExpression(decl.initializer)) {
    throw new Error("Expected meta const initialiser to be an object literal");
  }
  return decl.initializer;
}

/** Get the variable name from the emitted meta const. */
function getMetaName(nodes: readonly ts.Node[]): string {
  const last = nodes[nodes.length - 1] as ts.VariableStatement;
  const decl = last.declarationList.declarations[0];
  if (!ts.isIdentifier(decl.name)) throw new Error("meta var name not an identifier");
  return decl.name.text;
}

// ===========================================================================
// reflectAttribute — declarative metadata
// ===========================================================================

describe("reflectAttribute (metadata)", () => {
  it("declares the expected macro descriptor", () => {
    expect(reflectAttribute.name).toBe("reflect");
    expect(reflectAttribute.module).toBe("typesugar");
    expect(reflectAttribute.kind).toBe("attribute");
    expect(reflectAttribute.validTargets).toContain("interface");
    expect(reflectAttribute.validTargets).toContain("class");
    expect(reflectAttribute.validTargets).toContain("type");
  });
});

// ===========================================================================
// reflectAttribute — interface targets
// ===========================================================================

describe("reflectAttribute on interface", () => {
  it("emits original target plus a meta const named __<Name>_meta__", () => {
    const { nodes, diagnostics } = runReflectAttribute(
      `interface User { id: number; name: string; email: string; }`,
      (sf) => sf.statements.find(ts.isInterfaceDeclaration)
    );
    expect(diagnostics).toHaveLength(0);
    expect(nodes).toHaveLength(2);
    expect(ts.isInterfaceDeclaration(nodes[0])).toBe(true);
    expect(ts.isVariableStatement(nodes[1])).toBe(true);
    expect(getMetaName(nodes)).toBe("__User_meta__");
  });

  it("emits an exported const declaration for the meta", () => {
    const { nodes } = runReflectAttribute(`interface User { id: number; }`, (sf) =>
      sf.statements.find(ts.isInterfaceDeclaration)
    );
    const stmt = nodes[1] as ts.VariableStatement;
    expect(stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)).toBe(true);
    expect((stmt.declarationList.flags & ts.NodeFlags.Const) !== 0).toBe(true);
  });

  it("populates name/kind from the interface declaration", () => {
    const { nodes } = runReflectAttribute(`interface User { id: number; name: string; }`, (sf) =>
      sf.statements.find(ts.isInterfaceDeclaration)
    );
    const obj = getMetaObject(nodes);
    expect(getStringProp(obj, "name")).toBe("User");
    expect(getStringProp(obj, "kind")).toBe("interface");
  });

  it("emits one fields entry per property with name/type strings", () => {
    const { nodes } = runReflectAttribute(
      `interface User { id: number; name: string; email: string; }`,
      (sf) => sf.statements.find(ts.isInterfaceDeclaration)
    );
    const obj = getMetaObject(nodes);
    const fields = getArrayProp(obj, "fields")!;
    expect(fields.elements).toHaveLength(3);

    const names: string[] = [];
    const types: string[] = [];
    for (const el of fields.elements) {
      const f = el as ts.ObjectLiteralExpression;
      names.push(getStringProp(f, "name")!);
      types.push(getStringProp(f, "type")!);
    }
    expect(names).toEqual(["id", "name", "email"]);
    expect(types).toEqual(["number", "string", "string"]);
  });

  it("marks optional and readonly field flags via factory.createTrue/False", () => {
    const { nodes } = runReflectAttribute(
      `interface Mixed { readonly id: number; nickname?: string; }`,
      (sf) => sf.statements.find(ts.isInterfaceDeclaration)
    );
    const obj = getMetaObject(nodes);
    const fields = getArrayProp(obj, "fields")!;
    const byName: Record<string, ts.ObjectLiteralExpression> = {};
    for (const el of fields.elements) {
      const f = el as ts.ObjectLiteralExpression;
      byName[getStringProp(f, "name")!] = f;
    }
    expect(getBoolProp(byName.id, "readonly")).toBe(true);
    expect(getBoolProp(byName.id, "optional")).toBe(false);
    expect(getBoolProp(byName.nickname, "optional")).toBe(true);
    expect(getBoolProp(byName.nickname, "readonly")).toBe(false);
  });

  it("emits an empty fields array for a property-less interface", () => {
    const { nodes } = runReflectAttribute(`interface Empty {}`, (sf) =>
      sf.statements.find(ts.isInterfaceDeclaration)
    );
    const obj = getMetaObject(nodes);
    const fields = getArrayProp(obj, "fields")!;
    expect(fields.elements).toHaveLength(0);
    expect(getStringProp(obj, "name")).toBe("Empty");
    expect(getStringProp(obj, "kind")).toBe("interface");
  });

  it("records type parameter names in `typeParameters`", () => {
    const { nodes } = runReflectAttribute(`interface Box<T, U> { value: T; tag: U; }`, (sf) =>
      sf.statements.find(ts.isInterfaceDeclaration)
    );
    const obj = getMetaObject(nodes);
    const tps = getArrayProp(obj, "typeParameters")!;
    const names = tps.elements.map((e) => (e as ts.StringLiteral).text);
    expect(names).toEqual(["T", "U"]);
  });
});

// ===========================================================================
// reflectAttribute — class targets
// ===========================================================================

describe("reflectAttribute on class", () => {
  it("emits a meta const for a class with fields and methods", () => {
    const source = `
      class Counter {
        count: number = 0;
        readonly id: string = "x";
        increment(): void {}
        async fetch(url: string): Promise<string> { return url; }
      }
    `;
    const { nodes, diagnostics } = runReflectAttribute(source, (sf) =>
      sf.statements.find(ts.isClassDeclaration)
    );
    expect(diagnostics).toHaveLength(0);
    expect(getMetaName(nodes)).toBe("__Counter_meta__");
    const obj = getMetaObject(nodes);
    expect(getStringProp(obj, "name")).toBe("Counter");
    expect(getStringProp(obj, "kind")).toBe("class");
  });

  it("separates instance fields from instance methods", () => {
    const source = `
      class Counter {
        count: number = 0;
        readonly id: string = "x";
        increment(): void {}
        async fetch(url: string): Promise<string> { return url; }
      }
    `;
    const { nodes } = runReflectAttribute(source, (sf) =>
      sf.statements.find(ts.isClassDeclaration)
    );
    const obj = getMetaObject(nodes);
    const fields = getArrayProp(obj, "fields")!;
    const methods = getArrayProp(obj, "methods")!;

    const fieldNames = fields.elements
      .map((e) => getStringProp(e as ts.ObjectLiteralExpression, "name")!)
      .sort();
    const methodNames = methods.elements
      .map((e) => getStringProp(e as ts.ObjectLiteralExpression, "name")!)
      .sort();
    expect(fieldNames).toEqual(["count", "id"]);
    expect(methodNames).toEqual(["fetch", "increment"]);
  });

  it("encodes method parameters with name/type/optional flags", () => {
    const source = `
      class Greeter {
        greet(name: string, formal?: boolean): string { return name; }
      }
    `;
    const { nodes } = runReflectAttribute(source, (sf) =>
      sf.statements.find(ts.isClassDeclaration)
    );
    const obj = getMetaObject(nodes);
    const methods = getArrayProp(obj, "methods")!;
    const greet = methods.elements[0] as ts.ObjectLiteralExpression;
    const params = getArrayProp(greet, "parameters")!;
    expect(params.elements).toHaveLength(2);

    const p0 = params.elements[0] as ts.ObjectLiteralExpression;
    const p1 = params.elements[1] as ts.ObjectLiteralExpression;
    expect(getStringProp(p0, "name")).toBe("name");
    expect(getStringProp(p0, "type")).toBe("string");
    expect(getBoolProp(p0, "optional")).toBe(false);
    expect(getStringProp(p1, "name")).toBe("formal");
    expect(getBoolProp(p1, "optional")).toBe(true);
  });

  it("marks async methods with isAsync=true", () => {
    const source = `
      class Fetcher {
        async load(): Promise<void> { return; }
        ready(): void {}
      }
    `;
    const { nodes } = runReflectAttribute(source, (sf) =>
      sf.statements.find(ts.isClassDeclaration)
    );
    const methods = getArrayProp(getMetaObject(nodes), "methods")!;
    const byName: Record<string, ts.ObjectLiteralExpression> = {};
    for (const el of methods.elements) {
      const m = el as ts.ObjectLiteralExpression;
      byName[getStringProp(m, "name")!] = m;
    }
    expect(getBoolProp(byName.load, "isAsync")).toBe(true);
    expect(getBoolProp(byName.ready, "isAsync")).toBe(false);
  });

  it("preserves class type parameter names", () => {
    const source = `class Container<T> { value!: T; }`;
    const { nodes } = runReflectAttribute(source, (sf) =>
      sf.statements.find(ts.isClassDeclaration)
    );
    const tps = getArrayProp(getMetaObject(nodes), "typeParameters")!;
    expect(tps.elements.map((e) => (e as ts.StringLiteral).text)).toEqual(["T"]);
  });
});

// ===========================================================================
// reflectAttribute — type alias targets
// ===========================================================================

describe("reflectAttribute on type alias (product)", () => {
  it("emits a meta const with kind='type' for a record-shaped alias", () => {
    const { nodes } = runReflectAttribute(`type Point = { a: number; b: string };`, (sf) =>
      sf.statements.find(ts.isTypeAliasDeclaration)
    );
    expect(getMetaName(nodes)).toBe("__Point_meta__");
    const obj = getMetaObject(nodes);
    expect(getStringProp(obj, "name")).toBe("Point");
    expect(getStringProp(obj, "kind")).toBe("type");
  });

  it("extracts both fields with the right types", () => {
    const { nodes } = runReflectAttribute(`type Point = { a: number; b: string };`, (sf) =>
      sf.statements.find(ts.isTypeAliasDeclaration)
    );
    const fields = getArrayProp(getMetaObject(nodes), "fields")!;
    const names: string[] = [];
    const types: string[] = [];
    for (const el of fields.elements) {
      const f = el as ts.ObjectLiteralExpression;
      names.push(getStringProp(f, "name")!);
      types.push(getStringProp(f, "type")!);
    }
    expect(names.sort()).toEqual(["a", "b"]);
    expect(new Set(types)).toEqual(new Set(["number", "string"]));
  });
});

describe("reflectAttribute on type alias (sum)", () => {
  it("emits kind='union' with a `variants` array for a discriminated union", () => {
    const source = `
      type Shape =
        | { kind: "circle"; radius: number }
        | { kind: "square"; side: number };
    `;
    const { nodes } = runReflectAttribute(source, (sf) =>
      sf.statements.find(ts.isTypeAliasDeclaration)
    );
    const obj = getMetaObject(nodes);
    expect(getStringProp(obj, "name")).toBe("Shape");
    expect(getStringProp(obj, "kind")).toBe("union");

    expect(
      getArrayProp(obj, "variants")!.elements.map((e) => (e as ts.StringLiteral).text)
    ).toEqual(['{ kind: "circle"; radius: number; }', '{ kind: "square"; side: number; }']);
    // The fields every variant has, as `typeInfo<Shape>()` lists them.
    const fields = getArrayProp(obj, "fields")!;
    expect(
      fields.elements.map((e) => getStringProp(e as ts.ObjectLiteralExpression, "name"))
    ).toEqual(["kind"]);
  });
});

// ===========================================================================
// reflectAttribute — unsupported targets
// ===========================================================================

describe("reflectAttribute on unsupported declarations", () => {
  it("returns the target unchanged when the declaration is not supported", () => {
    // Use an enum, which extractTypeInfo doesn't handle — should yield a single
    // node (the original) and no meta const.
    const { nodes } = runReflectAttribute(`enum Color { Red, Green }`, (sf) =>
      sf.statements.find(ts.isEnumDeclaration)
    );
    expect(nodes).toHaveLength(1);
    expect(ts.isEnumDeclaration(nodes[0])).toBe(true);
  });
});

// ===========================================================================
// typeInfoMacro — expression form
// ===========================================================================

describe("typeInfoMacro (expression form)", () => {
  // The source declares a stub `typeInfo<T>(): unknown` so the call expression
  // parses and the type checker can resolve the type argument.
  const STUB = `declare function typeInfo<T>(): unknown;\n`;

  it("declares the expected macro descriptor", () => {
    expect(typeInfoMacro.name).toBe("typeInfo");
    expect(typeInfoMacro.kind).toBe("expression");
  });

  it("returns an ObjectLiteralExpression with name/kind/fields properties", () => {
    const source = STUB + `interface U { id: number; name: string; }\nconst x = typeInfo<U>();`;
    const { expanded, diagnostics } = runTypeInfoMacro(source, (sf) =>
      findFirst(sf, ts.isCallExpression)
    );
    expect(diagnostics).toHaveLength(0);
    expect(ts.isObjectLiteralExpression(expanded)).toBe(true);
    const obj = expanded as ts.ObjectLiteralExpression;
    expect(getStringProp(obj, "name")).toBe("U");
    expect(getStringProp(obj, "kind")).toBe("interface");
    const fields = getArrayProp(obj, "fields")!;
    expect(fields.elements).toHaveLength(2);
  });

  it("emits each field as an ObjectLiteralExpression with name/type/optional/readonly", () => {
    const source =
      STUB +
      `interface U { id: number; readonly tag: string; nick?: string; }\nconst x = typeInfo<U>();`;
    const { expanded } = runTypeInfoMacro(source, (sf) => findFirst(sf, ts.isCallExpression));
    const fields = getArrayProp(expanded as ts.ObjectLiteralExpression, "fields")!;
    const byName: Record<string, ts.ObjectLiteralExpression> = {};
    for (const el of fields.elements) {
      const f = el as ts.ObjectLiteralExpression;
      byName[getStringProp(f, "name")!] = f;
    }
    expect(Object.keys(byName).sort()).toEqual(["id", "nick", "tag"]);
    expect(getStringProp(byName.id, "type")).toBe("number");
    expect(getBoolProp(byName.tag, "readonly")).toBe(true);
    expect(getBoolProp(byName.nick, "optional")).toBe(true);
  });

  it("uses kind='class' when the type argument is a class", () => {
    const source = STUB + `class C { x = 1; y = "a"; }\nconst t = typeInfo<C>();`;
    const { expanded } = runTypeInfoMacro(source, (sf) => findFirst(sf, ts.isCallExpression));
    const obj = expanded as ts.ObjectLiteralExpression;
    expect(getStringProp(obj, "name")).toBe("C");
    expect(getStringProp(obj, "kind")).toBe("class");
  });

  it("falls back to kind='type' for type-alias products", () => {
    const source = STUB + `type R = { a: number; b: string };\nconst t = typeInfo<R>();`;
    const { expanded } = runTypeInfoMacro(source, (sf) => findFirst(sf, ts.isCallExpression));
    const obj = expanded as ts.ObjectLiteralExpression;
    // typeInfoMacro derives kind from the symbol's declaration; for a type
    // alias the underlying object type's symbol is anonymous, so kind stays
    // "type" (the default in the macro).
    expect(getStringProp(obj, "kind")).toBe("type");
    const fields = getArrayProp(obj, "fields")!;
    expect(fields.elements).toHaveLength(2);
  });

  it("an optional field's type is its declared type, without the undefined optionality adds", () => {
    // Before: `age?: number` reported type "number | undefined" (the checker's
    // type of the optional property under strict), beside optional: true.
    const source =
      STUB +
      `interface U { age?: number; nick?: string | null; id: number | undefined }\nconst t = typeInfo<U>();`;
    const { expanded } = runTypeInfoMacro(source, (sf) => findFirst(sf, ts.isCallExpression));
    const fields = getArrayProp(expanded as ts.ObjectLiteralExpression, "fields")!;
    const types = Object.fromEntries(
      fields.elements.map((e) => {
        const o = e as ts.ObjectLiteralExpression;
        return [getStringProp(o, "name"), getStringProp(o, "type")];
      })
    );
    expect(types).toEqual({ age: "number", nick: "string | null", id: "number | undefined" });
  });

  it("emits a class's methods with their signatures, apart from its fields (turf r2)", () => {
    // Before: typeInfo<Calculator>() had no `methods` (TypeInfo declares it),
    // so reflect-example.ts printed none, and listed the methods as fields.
    const source =
      STUB +
      `class Calc {
  label = "c";
  onDone: () => void = () => {};
  add(a: number, b: number): number { return a + b; }
  async load(id: string, retries?: number) { return id.length + (retries ?? 0); }
}
const t = typeInfo<Calc>();`;
    const { expanded } = runTypeInfoMacro(source, (sf) => findFirst(sf, ts.isCallExpression));
    const obj = expanded as ts.ObjectLiteralExpression;
    const fieldNames = getArrayProp(obj, "fields")!.elements.map((e) =>
      getStringProp(e as ts.ObjectLiteralExpression, "name")
    );
    expect(fieldNames.sort()).toEqual(["label", "onDone"]);
    const methods = getArrayProp(obj, "methods")!.elements.map(
      (e) => e as ts.ObjectLiteralExpression
    );
    const byName = Object.fromEntries(methods.map((m) => [getStringProp(m, "name"), m]));
    expect(Object.keys(byName).sort()).toEqual(["add", "load"]);
    expect(getStringProp(byName.add, "returnType")).toBe("number");
    expect(getBoolProp(byName.add, "isAsync")).toBe(false);
    expect(getBoolProp(byName.load, "isAsync")).toBe(true);
    expect(getStringProp(byName.load, "returnType")).toBe("Promise<number>");
    const params = getArrayProp(byName.load, "parameters")!.elements.map((e) => {
      const p = e as ts.ObjectLiteralExpression;
      return [getStringProp(p, "name"), getStringProp(p, "type"), getBoolProp(p, "optional")];
    });
    expect(params).toEqual([
      ["id", "string", false],
      ["retries", "number", true],
    ]);
  });

  it("instantiates a generic class's method parameters, optional ones too (review 8)", () => {
    // `set(v?: T)` was reported as "T" (its annotation, uninstantiated)
    // beside `get()`'s "number". An optional parameter or field of a
    // generic type shows its instantiated type, without the `undefined` its
    // optionality adds (as a non-generic one does).
    const source =
      STUB +
      `class Box<T> {
  label?: T;
  constructor(public value: T) {}
  set(v?: T): void { if (v !== undefined) this.value = v; }
  get(): T { return this.value; }
  put(v: T, retries?: number): void {}
}
const t = typeInfo<Box<number>>();`;
    const { expanded } = runTypeInfoMacro(source, (sf) =>
      findFirst(sf, (n): n is ts.CallExpression => ts.isCallExpression(n) && !!n.typeArguments)
    );
    const obj = expanded as ts.ObjectLiteralExpression;
    const methods = Object.fromEntries(
      getArrayProp(obj, "methods")!.elements.map((e) => {
        const m = e as ts.ObjectLiteralExpression;
        const params = getArrayProp(m, "parameters")!.elements.map((pe) => {
          const p = pe as ts.ObjectLiteralExpression;
          return [getStringProp(p, "name"), getStringProp(p, "type"), getBoolProp(p, "optional")];
        });
        return [getStringProp(m, "name"), { params, returnType: getStringProp(m, "returnType") }];
      })
    );
    expect(methods.get.returnType).toBe("number");
    expect(methods.set.params).toEqual([["v", "number", true]]);
    expect(methods.put.params).toEqual([
      ["v", "number", false],
      ["retries", "number", true],
    ]);
    const fields = Object.fromEntries(
      getArrayProp(obj, "fields")!.elements.map((e) => {
        const f = e as ts.ObjectLiteralExpression;
        return [getStringProp(f, "name"), getStringProp(f, "type")];
      })
    );
    expect(fields).toEqual({ label: "number", value: "number" });
  });

  it("drops only the undefined optionality adds, from any union (review 9)", () => {
    // `Box<boolean>`'s `label?: T` was "boolean | undefined" (the checker's
    // `undefined | false | true` has two other members), and `Box<string |
    // number>`'s "string | number | undefined", where the non-generic forms
    // are "boolean" and "string | number".
    const typeOf = (arg: string) => {
      const source =
        STUB +
        `class Box<T> {
  label?: T;
  maybe?: T | undefined;
  constructor(public value: T) {}
  set(v?: T): void {}
}
const t = typeInfo<Box<${arg}>>();`;
      const { expanded } = runTypeInfoMacro(source, (sf) =>
        findFirst(sf, (n): n is ts.CallExpression => ts.isCallExpression(n) && !!n.typeArguments)
      );
      const obj = expanded as ts.ObjectLiteralExpression;
      const fields = Object.fromEntries(
        getArrayProp(obj, "fields")!.elements.map((e) => {
          const f = e as ts.ObjectLiteralExpression;
          return [getStringProp(f, "name"), getStringProp(f, "type")];
        })
      );
      const set = getArrayProp(obj, "methods")!
        .elements.map((e) => e as ts.ObjectLiteralExpression)
        .find((m) => getStringProp(m, "name") === "set")!;
      const param = getArrayProp(set, "parameters")!.elements[0] as ts.ObjectLiteralExpression;
      return { label: fields.label, maybe: fields.maybe, set: getStringProp(param, "type") };
    };
    expect(typeOf("boolean")).toEqual({
      label: "boolean",
      maybe: "boolean | undefined",
      set: "boolean",
    });
    expect(typeOf("string | number")).toEqual({
      label: "string | number",
      maybe: "string | number | undefined",
      set: "string | number",
    });
    // `null` is the type's own, not optionality's.
    expect(typeOf("string | null")).toEqual({
      label: "string | null",
      maybe: "string | null | undefined",
      set: "string | null",
    });
  });

  it("emits an interface's method signatures as methods", () => {
    const source =
      STUB +
      `interface Repo { name: string; find(id: number): string | undefined; }
const t = typeInfo<Repo>();`;
    const { expanded } = runTypeInfoMacro(source, (sf) => findFirst(sf, ts.isCallExpression));
    const obj = expanded as ts.ObjectLiteralExpression;
    const methods = getArrayProp(obj, "methods")!.elements.map(
      (e) => e as ts.ObjectLiteralExpression
    );
    expect(methods.map((m) => getStringProp(m, "name"))).toEqual(["find"]);
    expect(getStringProp(methods[0], "returnType")).toBe("string | undefined");
    expect(getArrayProp(obj, "fields")!.elements).toHaveLength(1);
  });

  it("emits empty fields for an empty interface", () => {
    const source = STUB + `interface E {}\nconst t = typeInfo<E>();`;
    const { expanded } = runTypeInfoMacro(source, (sf) => findFirst(sf, ts.isCallExpression));
    const fields = getArrayProp(expanded as ts.ObjectLiteralExpression, "fields")!;
    expect(fields.elements).toHaveLength(0);
  });

  it("reports a diagnostic and returns the original call when no type argument is provided", () => {
    // Call with no type args — write source explicitly.
    const source = STUB + `const t = typeInfo();`;
    const { expanded, diagnostics } = runTypeInfoMacro(source, (sf) =>
      findFirst(sf, ts.isCallExpression)
    );
    expect(diagnostics.length).toBeGreaterThanOrEqual(1);
    expect(diagnostics[0].message).toMatch(/exactly one type argument/);
    expect(ts.isCallExpression(expanded)).toBe(true);
  });
});

describe("typeInfo<T>()'s declared type", () => {
  it("is TypeInfo, the shape the macro emits (checked by typecheck)", () => {
    // Before: the runtime stub declared `{ name; fields: { name; type }[] }`,
    // so `info.kind` and `info.fields[0].optional` were type errors and a
    // TypeInfo-typed parameter rejected the result.
    const take = (info: TypeInfo): string => info.kind;
    const call = (): TypeInfo => typeInfoStub<{ a: number }>();
    // Always there, so neither needs a `?.`.
    const names = ({ fields, methods }: TypeInfo): string[] =>
      [...fields, ...methods].map((m) => m.name);
    expect(typeof take).toBe("function");
    expect(typeof names).toBe("function");
    expect(() => call()).toThrow(/must be processed by the typesugar transformer/);
  });
});

describe("fieldNamesMacro", () => {
  const STUB = `declare function fieldNames<T>(): string[];\n`;
  function names(source: string): string[] {
    const { program, sourceFile, cleanup } = createProgramFromSource(STUB + source);
    try {
      let out: ts.Expression = ts.factory.createVoidZero();
      ts.transform(sourceFile, [
        (transformContext) => {
          const ctx: MacroContext = createMacroContext(program, sourceFile, transformContext);
          const call = findFirst(
            sourceFile,
            (n): n is ts.CallExpression => ts.isCallExpression(n) && !!n.typeArguments
          );
          out = fieldNamesMacro.expand(ctx, call, call.arguments);
          return (sf) => sf;
        },
      ]);
      return (out as ts.ArrayLiteralExpression).elements.map((e) => (e as ts.StringLiteral).text);
    } finally {
      cleanup();
    }
  }

  it("lists the fields typeInfo<T>().fields lists: no methods (review 8)", () => {
    // fieldNames<Box<number>>() was ['label', 'value', 'set', 'get'] while
    // typeInfo<Box<number>>().fields had only label and value.
    expect(
      names(`class Box<T> {
  label?: T;
  onDone: () => void = () => {};
  constructor(public value: T) {}
  set(v?: T): void {}
  get(): T { return this.value; }
}
const f = fieldNames<Box<number>>();`).sort()
    ).toEqual(["label", "onDone", "value"]);
    expect(
      names(`interface Repo { name: string; find(id: number): string; }
const f = fieldNames<Repo>();`)
    ).toEqual(["name"]);
    expect(names(`class P { #a = 1; private b = 2; c = 3; }\nconst f = fieldNames<P>();`)).toEqual([
      "c",
    ]);
    expect(names(`const f = fieldNames<string[]>();`)).toEqual([]);
  });
});

// ===========================================================================
// typeInfo<T>() and @reflect give the same metadata
// ===========================================================================

/** The value an emitted literal has at run time. */
function valueOf(node: ts.Expression): unknown {
  if (ts.isStringLiteral(node)) return node.text;
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (ts.isArrayLiteralExpression(node)) return node.elements.map(valueOf);
  if (ts.isObjectLiteralExpression(node)) {
    return Object.fromEntries(
      node.properties.map((p) => {
        const { name, initializer } = p as ts.PropertyAssignment;
        return [(name as ts.Identifier).text, valueOf(initializer)];
      })
    );
  }
  throw new Error(`unexpected ${ts.SyntaxKind[node.kind]}`);
}

/** `typeInfo<T>()` and `fieldNames<T>()` for a type `T` over `declarations`. */
function infoOf(type: string, declarations = ""): TypeInfo {
  const { expanded, diagnostics } = runTypeInfoMacro(
    `declare function typeInfo<T>(): unknown;\n${declarations}\nconst t = typeInfo<${type}>();`,
    (sf) => {
      const last = sf.statements[sf.statements.length - 1] as ts.VariableStatement;
      return last.declarationList.declarations[0].initializer as ts.CallExpression;
    }
  );
  expect(diagnostics).toEqual([]);
  return valueOf(expanded) as TypeInfo;
}

/** The metadata `@reflect` emits for the last declaration of `source`. */
function reflected(source: string): TypeInfo {
  const { nodes, diagnostics } = runReflectAttribute(
    source,
    (sf) => sf.statements[sf.statements.length - 1] as ts.DeclarationStatement
  );
  expect(diagnostics).toEqual([]);
  return valueOf(getMetaObject(nodes)) as TypeInfo;
}

describe("one builder for typeInfo<T>() and @reflect", () => {
  it("gives the same metadata for the same declaration", () => {
    for (const [name, source] of [
      [
        "A",
        `interface Base { b: number }\ninterface A extends Base { readonly a?: string; go(n: number): string; on: () => void }`,
      ],
      [
        "C",
        `class C { x = 1; constructor(readonly id: string) {} run(n = 1) { return [n]; } static make() { return new C("a"); } }`,
      ],
      ["R", `type R = { readonly a: number; b?: string }`],
      ["U", `type U = { kind: "a"; x: number } | { kind: "b"; y: string }`],
      ["S", `type S = string`],
    ]) {
      const { typeParameters, ...meta } = reflected(source);
      expect(typeParameters, name).toEqual([]);
      const { name: _shown, ...info } = infoOf(name, source);
      expect({ ...info, name }, name).toEqual(meta);
    }
  });

  it("types a method the way the checker does, without annotations", () => {
    const meta = reflected(`class Svc {
  find(id: number, opts = { deep: true }) { return [id]; }
  async load() { return 1; }
  static make() { return new Svc(); }
}`);
    expect(meta.methods).toEqual([
      {
        name: "find",
        parameters: [
          { name: "id", type: "number", optional: false },
          { name: "opts", type: "{ deep: boolean; }", optional: true },
        ],
        returnType: "number[]",
        isAsync: false,
        isStatic: false,
      },
      {
        name: "load",
        parameters: [],
        returnType: "Promise<number>",
        isAsync: true,
        isStatic: false,
      },
      { name: "make", parameters: [], returnType: "Svc", isAsync: false, isStatic: true },
    ]);
  });

  it("lists an interface's methods in `methods` and its bases in `extends`", () => {
    const meta = reflected(
      `interface Base<T> { b: T }\ninterface Repo extends Base<number> { get(id: string): string; onDone: () => void }`
    );
    expect(meta.methods.map((m) => m.name)).toEqual(["get"]);
    expect(meta.fields.map((f) => [f.name, f.type]).sort()).toEqual([
      ["b", "number"],
      ["onDone", "() => void"],
    ]);
    expect(meta.extends).toEqual(["Base"]);
    expect(infoOf("Repo", "interface Repo { a: 1 }")).not.toHaveProperty("extends");
  });
});

describe("kind", () => {
  const declarations = `interface I { a: 1 }
class C { a = 1 }
class G<T> { a!: T }
enum E { A, B }
type Rec = { a: 1 };`;
  for (const [type, kind] of [
    ["string", "primitive"],
    ["boolean", "primitive"],
    ['"a"', "primitive"],
    ["undefined", "primitive"],
    ['"a" | "b"', "union"],
    ["I | C", "union"],
    ["I & Rec", "intersection"],
    ["number[]", "array"],
    ["readonly I[]", "array"],
    ["[number, string]", "tuple"],
    ["(n: number) => string", "function"],
    ["E", "enum"],
    ["I", "interface"],
    ["C", "class"],
    ["G<number>", "class"],
    ["typeof C", "type"],
    ["Rec", "type"],
  ] as const) {
    it(`of ${type} is ${kind}`, () => {
      expect(infoOf(type, declarations).kind).toBe(kind);
    });
  }

  it("a union lists its variants, `boolean` as one", () => {
    expect(infoOf("string | boolean | I", declarations).variants!.sort()).toEqual([
      "I",
      "boolean",
      "string",
    ]);
  });
});

describe("what a type's members are", () => {
  const members = (info: TypeInfo) => [
    info.fields.map((f) => f.name).sort(),
    info.methods.map((m) => m.name).sort(),
  ];

  it("a branded union or boolean has its brand only", () => {
    for (const base of ["(string | number)", "boolean"]) {
      const type = `${base} & { readonly __brand: "Id" }`;
      expect(members(infoOf(type)), type).toEqual([["__brand"], []]);
      expect(members(reflected(`type Id = ${type}`)), type).toEqual([["__brand"], []]);
    }
  });

  it("a type parameter has the members its constraint declares", () => {
    for (const [constraint, fields] of [
      ["string", []],
      ["string[]", []],
      ["{ a: 1 }", ["a"]],
    ] as const) {
      const info = reflected(`type G<T extends ${constraint}> = T`);
      expect(members(info), constraint).toEqual([fields, []]);
    }
    expect(members(reflected(`type K<T> = keyof T`))).toEqual([[], []]);
  });

  const Repo = `interface Repo { name: string; find(id: number): string }`;

  it("a method mapped to something that can't be called is a field", () => {
    const flags = `${Repo}\ntype Flags = { [K in keyof Repo]: boolean };`;
    expect(members(reflected(flags))).toEqual([["find", "name"], []]);
    expect(members(infoOf("Flags", flags))).toEqual([["find", "name"], []]);
    expect(members(infoOf("Partial<Repo>", Repo))).toEqual([["name"], ["find"]]);
  });

  it("a field is readonly when the type, not only the declaration, says so", () => {
    const declarations = `interface Ro { readonly a: number; "b-c": string }
type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type Copy<T> = { [K in keyof T]: T[K] };`;
    const readonlyOf = (type: string) =>
      infoOf(type, declarations)
        .fields!.filter((f) => f.readonly)
        .map((f) => f.name)
        .sort();
    expect(readonlyOf("Ro")).toEqual(["a"]);
    expect(readonlyOf("Mutable<Ro>")).toEqual([]);
    expect(readonlyOf("Readonly<Ro>")).toEqual(["a", "b-c"]);
    expect(readonlyOf("Copy<Readonly<Ro>>")).toEqual(["a", "b-c"]);
    expect(readonlyOf("{ a: number } & Ro")).toEqual([]);
    expect(readonlyOf("{ x: 1 } & Ro")).toEqual(["a"]);
    expect(readonlyOf("{ a: number } | Ro")).toEqual(["a"]);
    expect(readonlyOf("Pick<Ro, 'a'>")).toEqual(["a"]);
    for (const [source, fields] of [
      [`interface I extends Readonly<{ a: number }> {}`, ["a"]],
      [`interface I extends Mutable<Ro> {}`, []],
      [`type I<T extends Readonly<{ a: 1 }>> = T`, ["a"]],
      [`const c = { a: 1 } as const;\ntype I = typeof c`, ["a"]],
      [`declare namespace N { const a: 1; let b: 1; }\ntype I = typeof N`, ["a"]],
      [`declare const ro: Ro;\nconst c = { ...ro };\ntype I = typeof c`, []],
      [`class I { get a() { return 1; } get b() { return 1; } set b(x) {} }`, ["a"]],
    ] as const) {
      const { fields: all } = reflected(`${declarations}\n${source}`);
      expect(
        all!.filter((f) => f.readonly).map((f) => f.name),
        source
      ).toEqual(fields);
    }
  });

  it("an optional field of a mapped type has the mapped type's type", () => {
    const declarations = `interface Opt { a?: string; b?: 1 | 2 }`;
    const typesOf = (type: string) =>
      infoOf(type, declarations).fields!.map((f) => [f.name, f.type, f.optional]);
    expect(typesOf("{ [K in keyof Opt]: number }")).toEqual([
      ["a", "number", true],
      ["b", "number", true],
    ]);
    expect(typesOf("Partial<{ a: string }>")).toEqual([["a", "string", true]]);
    expect(typesOf("Readonly<Opt>")).toEqual([
      ["a", "string", true],
      ["b", "1 | 2", true],
    ]);
    const a = `{ a?: string }`;
    expect(typesOf(`${a} | { [K in keyof ${a}]: null }`)).toEqual([["a", "string | null", true]]);
    expect(typesOf(`${a} & { [K in keyof ${a}]: "red" }`)).toEqual([["a", '"red"', true]]);
    expect(typesOf(`{ [K in keyof { a?: string | undefined }]: number }`)).toEqual([
      ["a", "number", true],
    ]);
    expect(typesOf(`{ a?: string | undefined }`)).toEqual([["a", "string | undefined", true]]);
  });

  it("a union has a field one member declares and the others index", () => {
    const type = "{ a: number } | { [key: string]: number }";
    expect(members(infoOf(type))).toEqual([["a"], []]);
    expect(members(infoOf("{ 0: 1; b: 1 } | { [key: number]: 1 }"))).toEqual([["0"], []]);
    expect(members(infoOf("{ a1: 1; b: 1 } | { [key: `a${string}`]: 1 }"))).toEqual([["a1"], []]);
  });

  it("types are shown whole, however long", () => {
    const names = Array.from({ length: 40 }, (_, i) => `"event-name-${i}"`).join(" | ");
    const source = `class Bus { last(): ${names} { throw 0; } on!: { f: ${names} }; is(x: unknown): x is ${names} { throw 0; } }`;
    const text = JSON.stringify([reflected(source), infoOf("Bus", source)]);
    expect(text).toContain("event-name-20");
    expect(text).not.toContain(" more ");
  });

  it("a type guard's return type is its predicate", () => {
    const meta = reflected(`interface G { isText(x: unknown): x is string }`);
    expect(meta.methods[0].returnType).toBe("x is string");
  });

  it("a base two declarations name is listed once, a whole enum is one variant", () => {
    const merged = `interface B { b: 1 }\ninterface A extends B { x: 1 }\ninterface A extends B { y: 1 }`;
    expect(reflected(merged).extends).toEqual(["B"]);
    const E = `enum E { A, B, C }`;
    expect(infoOf("E | undefined", E).variants!.sort()).toEqual(["E", "undefined"]);
    expect(infoOf("E.A | E.B", E).variants!.sort()).toEqual(["E.A", "E.B"]);
    const N = `declare namespace N1 { interface X { a: 1 } }\ndeclare namespace N2 { interface X { b: 1 } }`;
    expect(infoOf("N1.X | N2.X", N).variants).toHaveLength(2);
  });
});

describe("members code outside the type can't name", () => {
  const P = `const sym: unique symbol = Symbol("k");
class P {
  #secret = 1;
  private hidden = 2;
  protected inner = 3;
  open = 4;
  [sym] = 5;
  "__@quoted" = 6;
  constructor(private arg: number, public shown: number) {}
  private helper() {}
  use() { return this.#secret + this.hidden + this.arg; }
  private static build() {}
}`;

  it("symbol, #private, private and protected members are left out", () => {
    const info = infoOf("P", P);
    expect(info.fields.map((f) => f.name).sort()).toEqual(["__@quoted", "open", "shown"]);
    expect(info.methods.map((m) => m.name)).toEqual(["use"]);
    expect(reflected(P).fields).toEqual(info.fields);
  });

  it("a primitive's or array's library members are not the type's", () => {
    for (const type of [
      "string",
      "number[]",
      "[number, string]",
      '"a" | "b"',
      "string | { a: 1 }",
    ]) {
      const info = infoOf(type);
      expect([type, info.fields, info.methods]).toEqual([type, [], []]);
    }
    expect(infoOf(`string & { readonly __brand: "Id" }`).fields!.map((f) => f.name)).toEqual([
      "__brand",
    ]);
  });
});
