/**
 * `@impl` registers instance methods for specialization keyed by the
 * DECLARATION (there is no lookup by name), so two unrelated same-named
 * instances (different files) stay distinguishable. It registers none of an
 * instance that may be another one by the time a method is called.
 */

import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { createMacroContext } from "@typesugar/core";
import type { MacroContext } from "@typesugar/core";
import { implAttribute } from "./typeclass.js";
import { getInstanceMethodsForDeclaration } from "./specialize.js";

function withProgram(files: Record<string, string>, fn: (program: ts.Program) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spec-decl-"));
  try {
    const abs = Object.entries(files).map(([rel, src]) => {
      const p = path.join(dir, rel);
      fs.writeFileSync(p, src);
      return p;
    });
    const options: ts.CompilerOptions = {
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.ESNext,
      strict: true,
      noEmit: true,
    };
    fn(ts.createProgram(abs, options));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function inContext(program: ts.Program, sf: ts.SourceFile, fn: (ctx: MacroContext) => void) {
  ts.transform(sf, [
    (tc) => {
      fn(createMacroContext(program, sf, tc));
      return (s) => s;
    },
  ]);
}

function firstVarDecl(sf: ts.SourceFile): ts.VariableDeclaration {
  const stmt = sf.statements.find(ts.isVariableStatement)!;
  return stmt.declarationList.declarations[0];
}

const bodyText = (n: ts.Node | undefined) => (n ? n.getText() : undefined);

describe("registerInstanceMethodsFromAST — declaration identity", () => {
  it("@impl: same-named instances in two files are kept apart by declaration", () => {
    const src = (body: string) =>
      `interface Eq<A> { equals(a: A, b: A): boolean }\n` +
      `interface Thing { n: number }\n` +
      `const eqThing: Eq<Thing> = { equals: (a, b) => ${body} };\n`;
    withProgram({ "a.ts": src("a.n === b.n"), "b.ts": src("a.n !== b.n") }, (program) => {
      const decls: ts.VariableDeclaration[] = [];
      for (const f of ["a.ts", "b.ts"]) {
        const sf = program.getSourceFiles().find((s) => s.fileName.endsWith(`/${f}`))!;
        const stmt = sf.statements.find(ts.isVariableStatement)!;
        decls.push(firstVarDecl(sf));
        inContext(program, sf, (ctx) => {
          const dec = ctx.factory.createDecorator(ctx.factory.createIdentifier("impl"));
          implAttribute.expand(ctx, dec, stmt as unknown as ts.Declaration, [
            ctx.factory.createStringLiteral("Eq<Thing>"),
          ]);
        });
      }
      const [a, b] = decls.map((d) => getInstanceMethodsForDeclaration(program, d));
      expect(bodyText(a?.methods.get("equals")?.node)).toContain("a.n === b.n");
      expect(bodyText(b?.methods.get("equals")?.node)).toContain("a.n !== b.n");
      expect(a).not.toBe(b);
    });
  });

  it("@impl: registers by the decorated declaration", () => {
    const code =
      `interface Eq<A> { equals(a: A, b: A): boolean }\n` +
      `interface Thing { n: number }\n` +
      `const eqThingAttr: Eq<Thing> = { equals: (a, b) => a.n === b.n };\n`;
    withProgram({ "c.ts": code }, (program) => {
      const sf = program.getSourceFiles().find((s) => s.fileName.endsWith("/c.ts"))!;
      const stmt = sf.statements.find(ts.isVariableStatement)!;
      inContext(program, sf, (ctx) => {
        const dec = ctx.factory.createDecorator(ctx.factory.createIdentifier("impl"));
        implAttribute.expand(ctx, dec, stmt as unknown as ts.Declaration, [
          ctx.factory.createStringLiteral("Eq<Thing>"),
        ]);
      });
      const entry = getInstanceMethodsForDeclaration(program, firstVarDecl(sf));
      expect(entry?.brand).toBe("Thing");
      expect(bodyText(entry?.methods.get("equals")?.node)).toContain("a.n === b.n");
    });
  });

  it.each([
    [false, "is a variable given another", "let", "eqThing = { equals: () => false };"],
    [false, "has a method replaced", "const", "eqThing.equals = () => false;"],
    [false, "has a method replaced by a pattern", "const", "[eqThing.equals] = [() => false];"],
    [false, "has a method deleted", "const", "delete (eqThing as any).equals;"],
    [false, "is given to `Object.assign`", "const", "Object.assign(eqThing, {});"],
    [true, "shares its name with a changed one", "const", "{ let eqThing = 1; eqThing = 2; }"],
  ])("@impl: registers (%s) an instance that %s", (registered, _, keyword, change) => {
    const code =
      `interface Eq<A> { equals(a: A, b: A): boolean }\n` +
      `interface Thing { n: number }\n` +
      `${keyword} eqThing: Eq<Thing> = { equals: (a, b) => a.n === b.n };\n${change}\n`;
    withProgram({ "changed.ts": code }, (program) => {
      const sf = program.getSourceFiles().find((s) => s.fileName.endsWith("/changed.ts"))!;
      const stmt = sf.statements.find(ts.isVariableStatement)!;
      inContext(program, sf, (ctx) => {
        const dec = ctx.factory.createDecorator(ctx.factory.createIdentifier("impl"));
        implAttribute.expand(ctx, dec, stmt as unknown as ts.Declaration, [
          ctx.factory.createStringLiteral("Eq<Thing>"),
        ]);
      });
      const entry = getInstanceMethodsForDeclaration(program, firstVarDecl(sf));
      expect(entry !== undefined).toBe(registered);
    });
  });
});
