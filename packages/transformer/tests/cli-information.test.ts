/**
 * A macro's information (severity `info`) asks for no change, so only `expand`
 * prints it. TS9602, a call that isn't specialized, is information. What a
 * macro that the user called can't do stays a warning.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { describe, it, expect } from "vitest";
import { CLI_TIMEOUT, cliProjects, hasBuild } from "./cli-project.js";

const project = cliProjects();

const SKIPPED = `import "typesugar/required";
import { ordNumber, type Ord } from "@typesugar/std";
const max = <A>(a: A, b: A, O: Ord<A>): A => (O.compare(a, b) < 0 ? b : a);
function sum<A>(xs: A[], O: Ord<A>): number {
  let n = 0;
  for (const x of xs) n += O.compare(x, x);
  return n;
}
/** @impl Ord<number> */
const own: Ord<number> = { ...ordNumber, compare: (a, b) => (a < b ? -1 : a > b ? 1 : 0) };
console.log(max(1, 2, ordNumber), sum([1], ordNumber), sum([1], own), ordNumber === own);
`;

const AT_MAX = /main\.ts\(11,13\): info: .*\[TS9602\] Auto-specialization of max skipped/;

describe.skipIf(!hasBuild).concurrent("a skipped specialization (TS9602)", () => {
  const dir = project("skipped", { "main.ts": SKIPPED });

  it.each([["build"], ["check"], ["run", "main.ts"]])(
    "%s doesn't print it",
    async (...args) => {
      const { output } = await dir.cli(...args);
      expect(output).not.toMatch(/9602|Auto-specialization|warning|error/);
    },
    CLI_TIMEOUT
  );

  it(
    "check --json doesn't have it",
    async () => {
      const report = JSON.parse((await dir.cli("check", "--json")).stdout);
      expect(report).toMatchObject({ ok: true, diagnostics: [], summary: { warnings: 0 } });
    },
    CLI_TIMEOUT
  );

  it(
    "expand prints it, as information, at the call",
    async () => {
      expect((await dir.cli("expand", "main.ts")).output).toMatch(AT_MAX);
    },
    CLI_TIMEOUT
  );

  it(
    "expand --ast prints it on stderr",
    async () => {
      const { stdout, output } = await dir.cli("expand", "main.ts", "--ast");
      expect(output).toMatch(/main\.ts\(11,13\): info TS9602: /);
      expect(() => JSON.parse(stdout)).not.toThrow();
    },
    CLI_TIMEOUT
  );
});

describe.skipIf(!hasBuild).concurrent("inlining that the user asked for", () => {
  it(
    "check still warns when forward() or specializeSchema() can't do it",
    async () => {
      const { cli } = project("asked", {
        "main.ts": `import "typesugar/required";
import { forward } from "@typesugar/macros";
import { specializeSchema } from "@typesugar/effect";
interface Store { get(id: string): string; get(id: number): string }
declare const store: Store;
declare const schema: any;
const log = <A>(name: string, body: () => A): A => (console.log(name), body());
export const logged = forward<Store>(store, { around: log });
export const decode = specializeSchema(schema);
`,
      });
      const { output } = await cli("check");
      expect(output).toMatch(/main\.ts\(8,23\): warning .*'get' is overloaded/);
      expect(output).toMatch(/main\.ts\(9,40\): warning .*falling back to runtime decoding/);
    },
    CLI_TIMEOUT
  );
});
