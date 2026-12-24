/**
 * deriveTagNames / parseDeriveList: the one parser for a `@derive` /
 * `@deriving` JSDoc tag's list. A tag's comment runs to the next tag, so prose
 * after the list must not add names (method sugar matched "Show" in the
 * description of a `@derive(Eq)` type and emitted a `Point.Show` that never
 * exists; the suppression rule took every word of the prose as a derive).
 */
import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import {
  appliedDeriveTagNames,
  defineDeriveMacro,
  deriveTagNames,
  globalRegistry,
  parseDeriveList,
} from "../src/index.js";

function tagOf(doc: string, imports = ""): ts.JSDocTag {
  const text = `${imports}\n${doc}\ninterface P {}`;
  const sf = ts.createSourceFile("/x.ts", text, ts.ScriptTarget.ES2022, true);
  const iface = sf.statements.find(ts.isInterfaceDeclaration)!;
  return ts.getJSDocTags(iface).find((t) => /^deriv/.test(t.tagName.text))!;
}

describe("deriveTagNames", () => {
  it("reads the parenthesized and the bare forms", () => {
    expect(deriveTagNames(tagOf(`/** @derive(Eq, Clone) */`))).toEqual(["Eq", "Clone"]);
    expect(deriveTagNames(tagOf(`/** @derive Eq, Clone */`))).toEqual(["Eq", "Clone"]);
    expect(deriveTagNames(tagOf(`/** @deriving (Show, Eq) */`))).toEqual(["Show", "Eq"]);
  });

  it("ignores prose after the list", () => {
    expect(
      deriveTagNames(tagOf(`/**\n * @derive(Eq)\n * Points compare by value; Show them.\n */`))
    ).toEqual(["Eq"]);
    expect(
      deriveTagNames(tagOf(`/**\n * @derive Eq, Ord\n * Ordered by id, then Show name.\n */`))
    ).toEqual(["Eq", "Ord"]);
  });

  it("is empty for an empty tag", () => {
    expect(parseDeriveList("")).toEqual([]);
    expect(parseDeriveList("   ")).toEqual([]);
  });
});

describe("appliedDeriveTagNames: a derive that a package registers", () => {
  const derive = { module: "tag-names-pkg", expand: () => [] };
  globalRegistry.register(defineDeriveMacro({ ...derive, name: "Plain" }));
  globalRegistry.register(defineDeriveMacro({ ...derive, name: "Token", exportName: "Token" }));
  globalRegistry.register(
    defineDeriveMacro({ ...derive, name: "Shape", exportName: "ShapeDerive" })
  );
  const applied = (imports: string) =>
    appliedDeriveTagNames(tagOf(`/** @derive(Plain, Token, Shape) */`, imports));

  it("applies where the file imports the package, unless it says that it has an export", () => {
    expect(applied(`import { other } from "tag-names-pkg";`)).toEqual(["Plain"]);
    expect(applied(`import "tag-names-pkg/sub";`)).toEqual(["Plain"]);
  });

  it("applies where the file imports it by name", () => {
    expect(applied(`import type { Token } from "tag-names-pkg";`)).toEqual(["Plain", "Token"]);
    expect(applied(`import { Token } from "./barrel.js";`)).toEqual(["Token"]);
  });

  it("doesn't apply where the file imports it by another name: the tag's is somebody else's", () => {
    expect(applied(`import { Token as Mine } from "tag-names-pkg";`)).toEqual(["Plain"]);
  });

  it("applies where the file imports it by the name it is exported under", () => {
    expect(applied(`import { ShapeDerive } from "tag-names-pkg";`)).toEqual(["Plain", "Shape"]);
    expect(applied(`import { ShapeDerive as S } from "tag-names-pkg/sub";`)).toEqual([
      "Plain",
      "Shape",
    ]);
    expect(applied(`import { ShapeDerive } from "other-pkg";`)).toEqual([]);
  });

  it("doesn't apply in a file that imports neither", () => {
    expect(applied(`import { other } from "other-pkg";`)).toEqual([]);
  });
});
