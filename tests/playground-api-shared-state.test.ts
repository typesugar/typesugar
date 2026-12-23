/**
 * One warm function instance answers many visitors, so nothing one request
 * sends may change what another request gets back.
 */
import { describe, it, expect } from "vitest";
import compileHandler from "../api/compile.js";
import lsHandler from "../api/ls.js";

type Handler = typeof compileHandler | typeof lsHandler;

async function post(handler: Handler, body: unknown): Promise<{ status: number; body: any }> {
  const reply = { status: 0, body: undefined as unknown };
  const res = {
    setHeader() {},
    status(status: number) {
      reply.status = status;
      return { json: (body: unknown) => (reply.body = body) };
    },
  };
  await handler({ method: "POST", headers: {}, socket: {}, body } as never, res as never);
  return reply as { status: number; body: any };
}

const diagnostics = (code: string, more: object = {}) =>
  post(lsHandler, { method: "getDiagnostics", code, ...more });

describe("/api/ls", () => {
  // A client-chosen name would let one request decide a file every other one reads.
  it("checks the code whatever fileName says", async () => {
    const r = await diagnostics(`export const n: number = "s";\n`, { fileName: "other.ts" });
    expect(r.status).toBe(200);
    expect(r.body.map((d: { code: number }) => d.code)).toEqual([2322]);
  });

  it("refuses oversized code", async () => {
    expect((await diagnostics(" ".repeat(1_000_001))).status).toBe(413);
    const r = await diagnostics("", { original: " ".repeat(100_001), sourceMap: {} });
    expect(r.status).toBe(413);
  });

  it("answers 400 to a source map it can't read", async () => {
    const r = await diagnostics("export {};", { original: "x", sourceMap: 5 });
    expect(r.status).toBe(400);
  });
});

describe("/api/compile", () => {
  it("never answers with the output of different code", async () => {
    // The two texts have the same 32-bit FNV-1a hash.
    const mine = "export const mine = 1;\n";
    await post(compileHandler, { code: `export const hijacked = "not your code"; //fER0ZE` });
    const r = await post(compileHandler, { code: mine });
    expect(r.body).toMatchObject({ code: mine, cached: false });
  });

  it("still answers repeated code from the cache", async () => {
    const code = "export const repeated = 1;\n";
    await post(compileHandler, { code });
    expect((await post(compileHandler, { code })).body).toMatchObject({ code, cached: true });
    expect((await post(compileHandler, { code, strict: true })).body.cached).toBe(false);
  });
});
