import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import * as path from "node:path";

it("package.json tells bundlers that importing ./macros has an effect", () => {
  const file = path.resolve(__dirname, "../../package.json");
  const { exports, sideEffects } = JSON.parse(readFileSync(file, "utf8"));
  const macros = exports["./macros"];
  // The import registers the macros; a bundler may drop any file not listed.
  expect(sideEffects).toEqual(
    expect.arrayContaining([macros.import.default, macros.require.default])
  );
});
