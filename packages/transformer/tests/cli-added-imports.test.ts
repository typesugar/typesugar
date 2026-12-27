/**
 * An import that a macro's output needs is in the text that `check --check=expanded` reads, and so is
 * the macro's call as written, which has no use for it. With `noUnusedLocals` that isn't an error.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { describe, it, expect } from "vitest";
import { CLI_TIMEOUT, cliProjects, found, hasBuild } from "./cli-project.js";

describe.skipIf(!hasBuild)("an import that a macro added", { timeout: CLI_TIMEOUT }, () => {
  it("is not an unused one, and one of the user's own is", async () => {
    const { cli } = cliProjects()(
      "added",
      {
        "main.ts": `import "typesugar/required";
import { assert, is } from "@typesugar/validate";
export const toUser = assert<{ name: string }>();
`,
      },
      { options: { noUnusedLocals: true } }
    );
    const { output } = await cli("check", "--check=expanded");
    expect(found(output)).toEqual(["main.ts(2,18) TS6133"]);
    expect(output).toContain("'is' is declared but its value is never read");
  });
});
