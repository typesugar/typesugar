import { describe, expect, it } from "vitest";
import { computeMacroCodeActions } from "../src/code-actions.js";

const manifest = {
  expressionMacroNames: new Set<string>(),
  taggedTemplateMacroNames: new Set(["gql"]),
  decoratorMacroNames: new Set<string>(),
};

describe("Expand macro", () => {
  it.each([
    ["gql`{ a }`", ["Expand gql"]],
    ["gql.billing`{ a }`", ["Expand gql"]],
    ['gql["billing"]`{ a }`', ["Expand gql"]],
    ["other`{ a }`", []],
  ])("is offered on %s", (text, titles) => {
    const at = text.indexOf("{");
    expect(computeMacroCodeActions(text, "a.ts", manifest, at, at).map((a) => a.title)).toEqual(
      titles
    );
  });
});
