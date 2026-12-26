import { describe, it, expect } from "vitest";
import * as ts from "typescript";
import { cloneNodeDeep } from "../src/ast-utils.js";
import { eraseTo, recordJavaScriptOnly, withKeptForms } from "../src/erased-expression.js";

const f = ts.factory;

describe("the checked text of a copy", () => {
  // `{ var _it; return (_it = 1); }` in the JavaScript, for `{ return one; }`.
  const made = (): ts.Statement => {
    const declared = f.createVariableStatement(undefined, [f.createVariableDeclaration("_it")]);
    recordJavaScriptOnly(declared);
    const js = f.createAssignment(f.createIdentifier("_it"), f.createNumericLiteral(1));
    const returned = f.createReturnStatement(eraseTo(f, js, () => f.createIdentifier("one")));
    return f.createBlock([declared, returned]);
  };
  const printed = (statement: ts.Statement): { js: string; checked: string } => {
    const file = f.updateSourceFile(ts.createSourceFile("/t.ts", "", ts.ScriptTarget.ES2022), [
      statement,
    ]);
    const print = (sf: ts.SourceFile): string =>
      ts.createPrinter().printFile(sf).replace(/\s+/g, " ").trim();
    return { js: print(file), checked: print(withKeptForms(file)?.file ?? file) };
  };

  it("is that of the original: its kept forms, and without what only the JavaScript has", () => {
    const expected = { js: "{ var _it; return (_it = 1); }", checked: "{ return one; }" };
    expect(printed(made())).toEqual(expected);
    expect(printed(cloneNodeDeep(made()))).toEqual(expected);
  });
});
