/** Tags with a member, name.member`...`: only for a macro that sets `memberTags` (PEP-067). */
import * as ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import {
  defineTaggedTemplateMacro,
  globalRegistry,
  tagParts,
  type TaggedTemplateMacroDef,
} from "@typesugar/core";
import { rewrittenSyntax } from "@typesugar/macros";
import { transformCode } from "../src/transform.js";

const MODULE = "member-tag-pkg";
const PACKAGE = `/node_modules/${MODULE}/index.d.ts`;

const macro = (name: string, memberTags?: boolean): TaggedTemplateMacroDef =>
  defineTaggedTemplateMacro({
    name,
    module: MODULE,
    memberTags,
    expand: (ctx, node) =>
      ctx.factory.createStringLiteral(`${name}/${tagParts(node.tag)!.member?.name ?? "none"}`),
  });

const macros = [macro("withMembers", true), macro("plain")];
beforeAll(() => macros.forEach((m) => globalRegistry.register(m)));

function programOf(body: string): ts.Program {
  const files: Record<string, string> = {
    "/a.ts": `import { withMembers, plain } from "${MODULE}";\n${body}`,
    [PACKAGE]: `type Tag = (s: TemplateStringsArray) => string;
      export const withMembers: Tag & { readonly [member: string]: Tag };
      export const plain: Tag & { readonly [member: string]: Tag };`,
  };
  const host: ts.CompilerHost = {
    getSourceFile: (name, version) =>
      name in files ? ts.createSourceFile(name, files[name], version, true) : undefined,
    getDefaultLibFileName: () => "lib.d.ts",
    writeFile: () => {},
    getCurrentDirectory: () => "/",
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (name) => name in files,
    readFile: (name) => files[name],
  };
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noLib: true,
  };
  return ts.createProgram(["/a.ts"], options, host);
}

function expand(body: string): string {
  const program = programOf(body);
  const { text } = program.getSourceFile("/a.ts")!;
  return transformCode(text, { fileName: "/a.ts", program }).code;
}

describe("a tag with a member", () => {
  it("is given to a macro that sets memberTags, in either form", () => {
    const code = expand(
      'export const x = [withMembers`a`, withMembers.one`a`, withMembers["two"]`a`];'
    );
    expect(code).toContain('["withMembers/none", "withMembers/one", "withMembers/two"]');
    // The import of the tag it replaced goes; the unused one stays.
    expect(code).toContain(`import { plain } from "${MODULE}"`);
  });

  it("is given to it with the assertion noUncheckedIndexedAccess asks for", () => {
    const code = expand("export const x = [withMembers.one!`a`, (withMembers.two as any)`a`];");
    expect(code).toContain('["withMembers/one", "withMembers/two"]');
  });

  it("is left as written for any other macro", () => {
    const code = expand("export const x = [plain`a`, plain.one`a`];");
    expect(code).toMatch(/\["plain\/none", plain\.one\s*`a`\]/);
  });

  it("is left as written when the member is computed", () => {
    expect(expand("const k = 'one'; export const x = withMembers[k]`a`;")).toMatch(
      /withMembers\[k\]\s*`a`/
    );
  });

  it("keeps a body with it from being copied, as the tag alone does", () => {
    const why = (body: string) => {
      const program = programOf(
        `declare const String: { raw: any };\nexport const f = () => ${body};`
      );
      return rewrittenSyntax(
        { typeChecker: program.getTypeChecker(), program },
        program.getSourceFile("/a.ts")!
      );
    };
    for (const tag of ["withMembers", "withMembers.one", 'withMembers["one"]', "withMembers.one!"])
      expect(why(`${tag}\`a\``)).toContain("the macro 'withMembers'");
    expect(why("String.raw`a`")).toBeUndefined();
    // Named like a macro that is loaded, or not: an import that is missing.
    for (const name of ["missing", "comptime"]) {
      for (const use of [`${name}(1)`, `${name}\`a\``, `${name}.one\`a\``])
        expect(why(use)).toBe(`it uses '${name}', which nothing declares`);
    }
  });
});
