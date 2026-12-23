/** What the playground's type checker (`api/ls.ts`) reports. */
import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import compileHandler from "../api/compile.js";
import lsHandler from "../api/ls.js";

async function post(handler: typeof lsHandler, body: unknown): Promise<any> {
  let reply: unknown;
  const res = { setHeader() {}, status: () => ({ json: (body: unknown) => (reply = body) }) };
  await handler({ method: "POST", headers: {}, socket: {}, body } as never, res as never);
  return reply;
}

const codes = (diagnostics: Array<{ code: number }>) => diagnostics.map((d) => d.code);

describe("/api/ls getDiagnostics", () => {
  it("reports names that don't exist", async () => {
    const code = `const total = 1;
export const a = totl + 1;
export const b = nowhere;
export const c: Missing.T = 1;
`;
    expect(codes(await post(lsHandler, { method: "getDiagnostics", code }))).toEqual([
      2552, 2304, 2503,
    ]);
  });

  // Their macros bind names (`x << xs`, `.case(x)`) that exist only in the source.
  it.each(["std/do-notation.ts", "std/pattern-matching.ts"])(
    "reports nothing for the names macros bind in %s",
    async (example) => {
      const original = fs.readFileSync(path.join(__dirname, "../docs/examples", example), "utf8");
      const { code, sourceMap } = await post(compileHandler, { code: original });
      const request = { method: "getDiagnostics", code, original };
      expect(await post(lsHandler, { ...request, sourceMap })).toEqual([]);
      expect(await post(lsHandler, request)).toEqual([]);
    }
  );
});
