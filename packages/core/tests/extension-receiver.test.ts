/** Which values can be passed to an extension function: what TypeScript says of the same call. */

import * as ts from "typescript";
import { describe, expect, it } from "vitest";
import { receiverMatchesFirstParam } from "../src/index.js";

const DECLARED = `
interface Box<T> { value: T }
interface Labels { label?: string }
interface Marker {}
interface Id { id: number }
declare function labelled<A>(self: Labels & Box<A>): A;
declare function either<A>(self: Box<A> | readonly A[]): A;
declare function withId<A extends Id>(self: A): A;
declare function each<A extends Id>(self: readonly A[]): A;
`;

/** Whether `value` fits the first parameter of `name`, and whether TypeScript accepts the call. */
function fits(name: string, value: string): { fits: boolean; compiles: boolean } {
  const file = ts.createSourceFile(
    "/a.ts",
    `${DECLARED}declare const value: ${value}; ${name}(value);`,
    ts.ScriptTarget.ES2022,
    true
  );
  const lib = `interface Array<T> { [n: number]: T; length: number } interface ReadonlyArray<T> { readonly [n: number]: T; readonly length: number }
interface Boolean {} interface CallableFunction {} interface Function {} interface IArguments {} interface NewableFunction {} interface Number {} interface Object {} interface RegExp {} interface String {}`;
  const libFile = ts.createSourceFile("/lib.d.ts", lib, ts.ScriptTarget.ES2022, true);
  const options = { strict: true, types: [] };
  const program = ts.createProgram(["/a.ts"], options, {
    ...ts.createCompilerHost(options),
    getDefaultLibFileName: () => "/lib.d.ts",
    getDefaultLibLocation: () => "/",
    getSourceFile: (at) => [file, libFile].find((f) => f.fileName === at),
  });
  const checker = program.getTypeChecker();
  const { expression } = file.statements.at(-1) as ts.ExpressionStatement;
  const call = expression as ts.CallExpression;
  const [signature] = checker.getTypeAtLocation(call.expression).getCallSignatures();
  const [given] = call.arguments;
  return {
    fits: receiverMatchesFirstParam(checker, checker.getTypeAtLocation(given), signature, given),
    compiles: program.getSemanticDiagnostics(file).length === 0,
  };
}

describe("a value and the first parameter of an extension function", () => {
  it.each([
    ["labelled", "Labels & Box<number>"],
    // `Labels` takes `Marker`, but not the whole: that has nothing in common with it.
    ["labelled", "Marker & Box<number>"],
    ["either", "Box<number> | number[]"],
    ["either", "Marker & Box<number>"],
    ["withId", "Id & Marker"],
    ["withId", "{ id: number; name: string }"],
    ["each", "readonly (Id & Marker)[]"],
  ])("fit: %s(%s)", (name, value) => {
    expect(fits(name, value)).toEqual({ fits: true, compiles: true });
  });

  it.each([
    ["labelled", "Box<number> & { label: number }"],
    ["either", "Box<number> | string"],
    ["withId", "Marker"],
    ["withId", "{ id: string }"],
    ["each", "readonly Marker[]"],
  ])("don't fit: %s(%s)", (name, value) => {
    expect(fits(name, value)).toEqual({ fits: false, compiles: false });
  });
});
