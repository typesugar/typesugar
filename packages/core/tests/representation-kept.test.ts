/** What is asked about an `@opaque` type's representation is kept over an edit that its file can't see. */

import * as ts from "typescript";
import { expect, it, vi } from "vitest";
import { askMember, type Keep, registerKeep, registerProgramWithTexts } from "../src/index.js";

const BOX = "/box.ts";
const TAG = "Shape<A>";
const box = `
import type { Shape } from "./shape";
/** @opaque ${TAG} */
export interface Box<A> { map(f: (a: A) => A): Box<A>; }
`;

const options: ts.CompilerOptions = { strict: true, noLib: true, types: [] };

function programOf(shape: string): ts.Program {
  const texts = new Map([
    [BOX, box],
    ["/shape.ts", shape],
  ]);
  const host: ts.CompilerHost = {
    ...ts.createCompilerHost(options),
    fileExists: (name) => texts.has(name),
    readFile: (name) => texts.get(name),
    directoryExists: () => true,
    getSourceFile: (name, target) =>
      texts.has(name) ? ts.createSourceFile(name, texts.get(name)!, target, true) : undefined,
  };
  return ts.createProgram([BOX], options, host);
}

const opaqueOf = (program: ts.Program): ts.InterfaceDeclaration =>
  program.getSourceFile(BOX)!.statements.find(ts.isInterfaceDeclaration)!;
const has = (program: ts.Program, name: string, copied = false) =>
  askMember(program, opaqueOf(program), TAG, name, copied);

/** As the project's checker does: kept by file, for as long as the file's own `known` is. */
function keeper(): Keep {
  const known = new Map<string, unknown>();
  return (what, file, find) => {
    const key = `${file} ${what}`;
    if (!known.has(key)) known.set(key, find());
    return known.get(key) as ReturnType<typeof find>;
  };
}

it("asks each question once, and tells them apart", () => {
  const keep = keeper();
  const first = programOf("export interface Shape<A> { inner: A }");
  registerKeep(first, keep);
  expect(has(first, "inner")).toEqual([true]);
  expect(has(first, "outer")).toEqual([false]);

  const next = programOf("export interface Shape<A> { inner: A }");
  registerKeep(next, keep);
  const make = vi.fn(() => {
    throw new Error("made again");
  });
  registerProgramWithTexts(next, make);
  expect(has(next, "inner")).toEqual([true]);
  expect(has(next, "outer")).toEqual([false]);
  expect(make).not.toHaveBeenCalled();
});

it("asks again where nothing is kept", () => {
  const first = programOf("export interface Shape<A> { inner: A }");
  registerKeep(first, keeper());
  expect(has(first, "inner")).toEqual([true]);
  const next = programOf("export interface Shape<A> { outer: A }");
  registerKeep(next, keeper());
  expect(has(next, "inner")).toEqual([false]);
});

it("doesn't keep that TypeScript failed", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const keep = keeper();
  const first = programOf("export interface Shape<A> { inner: A }");
  registerKeep(first, keep);
  registerProgramWithTexts(first, () => {
    throw new Error("no answer");
  });
  expect(has(first, "inner")).toBeUndefined();
  expect(warn).toHaveBeenCalledTimes(1);
  const next = programOf("export interface Shape<A> { inner: A }");
  registerKeep(next, keep);
  expect(has(next, "inner")).toEqual([true]);
  warn.mockRestore();
});
