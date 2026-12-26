/** What is asked about an `@opaque` type's representation is kept over an edit that its file can't see. */

import * as ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import {
  askMember,
  type Keep,
  keepWithTags,
  registerKeep,
  registerProgramHost,
  registerProgramWithTexts,
} from "../src/index.js";

const BOX = "/box.ts";
const TAG = "Shape<A>";
const boxOf = (tag: string) => `
import type { Shape } from "./shape";
/** @opaque ${tag} */
export interface Box<A> { map(f: (a: A) => A): Box<A>; }
`;

const options: ts.CompilerOptions = { strict: true, noLib: true, types: [] };

function programOf(shape: string, tag = TAG, others: [string, string][] = []): ts.Program {
  const texts = new Map([[BOX, boxOf(tag)], ["/shape.ts", shape], ...others]);
  const host: ts.CompilerHost = {
    ...ts.createCompilerHost(options),
    fileExists: (name) => texts.has(name),
    readFile: (name) => texts.get(name),
    directoryExists: () => true,
    getSourceFile: (name, target) =>
      texts.has(name) ? ts.createSourceFile(name, texts.get(name)!, target, true) : undefined,
  };
  const program = ts.createProgram([BOX], options, host);
  registerProgramHost(program, host);
  return program;
}

const opaqueOf = (program: ts.Program): ts.InterfaceDeclaration =>
  program.getSourceFile(BOX)!.statements.find(ts.isInterfaceDeclaration)!;
const has = (program: ts.Program, name: string, tag = TAG) =>
  askMember(program, opaqueOf(program), tag, name);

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
  // It isn't tried again in that program, and isn't an answer either.
  expect(has(first, "outer")).toBeUndefined();
  const next = programOf("export interface Shape<A> { inner: A }");
  registerKeep(next, keep);
  expect(has(next, "inner")).toEqual([true]);
  expect(has(next, "outer")).toEqual([false]);
  warn.mockRestore();
});

describe("a module that only the tag names", () => {
  const SHAPE = "export interface Shape<A> { inner: A }";
  const outside = (text: string): [string, string][] => [["/outside.ts", text]];

  it("isn't in the program, so what it says can be another after any edit", () => {
    const tag = `import("./outside").Shape<A>`;
    const keep = keeper();
    const first = programOf(SHAPE, tag, outside(SHAPE));
    expect(first.getSourceFile("/outside.ts")).toBeUndefined();
    registerKeep(first, keep);
    expect(has(first, "inner", tag)).toEqual([true]);
    const next = programOf(SHAPE, tag, outside("export interface Shape<A> { outer: A }"));
    registerKeep(next, keep);
    expect(has(next, "inner", tag)).toEqual([false]);
  });

  it("isn't there yet", () => {
    const tag = `import("./outside").Shape<A>`;
    const keep = keeper();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const first = programOf(SHAPE, tag);
    registerKeep(first, keep);
    expect(has(first, "inner", tag)).toBeUndefined();
    const next = programOf(SHAPE, tag, outside(SHAPE));
    registerKeep(next, keep);
    expect(has(next, "inner", tag)).toEqual([true]);
    vi.restoreAllMocks();
  });

  it("isn't in what another module asks for, and keeps nothing there either", () => {
    const tag = `import("./outside").Shape<A>`;
    const keep = keeper();
    const inner = (program: ts.Program) =>
      keepWithTags(
        program,
        "found with it",
        BOX,
        () => has(program, "inner", tag),
        () => new Map([[opaqueOf(program), tag]])
      );
    const first = programOf(SHAPE, tag, outside(SHAPE));
    registerKeep(first, keep);
    expect(inner(first)).toEqual([true]);
    const next = programOf(SHAPE, tag, outside("export interface Shape<A> { outer: A }"));
    registerKeep(next, keep);
    expect(inner(next)).toEqual([false]);
  });

  it.each([
    [`import("./shape", { with: { "resolution-mode": "import" } }).Shape<A>`],
    [`import("\\x2e/shape").Shape<A>`],
  ])("is asked about again where an edit of it may go unnoticed: %s", (tag) => {
    const keep = keeper();
    const first = programOf(SHAPE, tag);
    registerKeep(first, keep);
    expect(has(first, "inner", tag)).toEqual([true]);
    const next = programOf("export interface Shape<A> { outer: A }", tag);
    registerKeep(next, keep);
    expect(has(next, "inner", tag)).toEqual([false]);
  });

  it("is kept when it is a file of the program", () => {
    const tag = `import("./shape").Shape<A>`;
    const keep = keeper();
    const first = programOf(SHAPE, tag);
    registerKeep(first, keep);
    expect(has(first, "inner", tag)).toEqual([true]);
    const next = programOf(SHAPE, tag);
    registerKeep(next, keep);
    registerProgramWithTexts(next, () => {
      throw new Error("made again");
    });
    expect(has(next, "inner", tag)).toEqual([true]);
  });
});
