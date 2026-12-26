/** `mayBeGlobalAugmentationStub` never says no of a member that a `declare global` block has. */

import * as ts from "typescript";
import { expect, it } from "vitest";
import { mayBeGlobalAugmentationStub } from "../src/index.js";

function programOf(texts: Record<string, string>): ts.Program {
  const options: ts.CompilerOptions = { noLib: true, types: [] };
  const host: ts.CompilerHost = {
    ...ts.createCompilerHost(options),
    fileExists: (name) => name in texts,
    readFile: (name) => texts[name],
    getSourceFile: (name, target) =>
      name in texts ? ts.createSourceFile(name, texts[name]!, target, true) : undefined,
  };
  return ts.createProgram(Object.keys(texts), options, host);
}

const inGlobal = (member: string, before = "") => ({
  "/a.ts": `${before}\nexport {};\ndeclare global { interface Number { ${member} } }`,
});

it.each([
  ["a name", inGlobal("isBig(): boolean")],
  ["a string", inGlobal(`"isBig"(): boolean`)],
  ["a literal in brackets", inGlobal(`["isBig"](): boolean`)],
  ["an escape", inGlobal("is\\u0042ig(): boolean")],
  ["a constant", inGlobal("[NAME](): boolean", `declare const NAME: "is" + "Big";`)],
  [
    "a constant's property",
    inGlobal("[ Names.big ]?: () => boolean", `import { Names } from "./b";`),
  ],
  ["a constant after a comment", inGlobal("[/* k */ NAME](): boolean")],
  ["a constant before a comment", inGlobal("[NAME] /* k */ (): boolean")],
  ["a constant after a comment with a quote", inGlobal("[/* it's */ NAME](): boolean")],
  ["a constant with a comment in brackets", inGlobal("[NAME /* [1] */](): boolean")],
  ["a constant after a line comment", inGlobal("[ // it's\n NAME](): boolean")],
  ["a constant with another alphabet", inGlobal("[ÑAME](): boolean")],
  ["a constant's property in brackets", inGlobal(`[Names["big"]](): boolean`)],
  ["a property in brackets before a comment", inGlobal(`[Names["big"] /* x */](): boolean`)],
  ["an escape in a string", inGlobal(`"is\\x42ig"(): boolean`)],
  [
    "a constant, in a declared module",
    { "/a.d.ts": `declare module "m" { global { interface Number { [NAME]<T>(): T } } }` },
  ],
])("finds %s", (_what, texts) => {
  expect(mayBeGlobalAugmentationStub(programOf(texts), "isBig")).toBe(true);
});

it.each([
  ["another name", inGlobal("isSmall(): boolean")],
  ["a name outside the block", inGlobal("isSmall(): boolean", "export const isBig = 1;")],
  ["a known symbol", inGlobal("[Symbol.iterator](): boolean; [key: string]: unknown")],
  ["an indexed type", inGlobal("small: T[K]; other: T[K] | undefined")],
])("isn't asked about for %s", (_what, texts) => {
  expect(mayBeGlobalAugmentationStub(programOf(texts), "isBig")).toBe(false);
});
