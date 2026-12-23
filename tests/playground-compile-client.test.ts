/** The playground page's requests to `/api/compile`, with a server that answers when told to. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CompileClient,
  describeProblems,
  type CompileRequest,
} from "../docs/.vitepress/components/playground-compile-client.js";

interface Call {
  request: CompileRequest;
  signal: AbortSignal;
  answer(status?: number): void;
}

const calls: Call[] = [];
const request = (code: string, strict = false) => ({ code, fileName: "input.ts", strict });
const reply = (code: string, strict = false) => ({ status: "ok", result: { code, strict } });

/** `honourAbort: false` is a reply that had already arrived when the request was dropped. */
function serve(honourAbort = true) {
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
    const { code, strict } = JSON.parse(init.body as string) as CompileRequest;
    const signal = init.signal!;
    return new Promise<Response>((resolve, reject) => {
      if (honourAbort) signal.addEventListener("abort", () => reject(signal.reason));
      const answer = (status = 200) =>
        resolve(new Response(JSON.stringify({ code, strict }), { status }));
      calls.push({ request: request(code, strict), signal, answer });
    });
  });
}

describe("CompileClient", () => {
  let client: CompileClient<{ code: string; strict: boolean }>;

  beforeEach(() => {
    calls.length = 0;
    client = new CompileClient("test");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    serve();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function compiled(code: string, strict = false) {
    const outcome = client.compile(request(code, strict));
    calls.at(-1)?.answer();
    return outcome;
  }

  it("asks the server again when only Strict changed", async () => {
    expect(await compiled("a")).toEqual(reply("a"));
    expect(await compiled("a", true)).toEqual(reply("a", true));
    expect(calls.map((c) => c.request.strict)).toEqual([false, true]);
  });

  it("answers repeated code from the cache, and forgets the least recently used", async () => {
    for (let i = 0; i < 50; i++) await compiled(`v${i}`);
    expect(await client.compile(request("v0"))).toEqual(reply("v0"));
    expect(calls).toHaveLength(50);

    await compiled("one more");
    expect(await client.compile(request("v0"))).toEqual(reply("v0"));
    expect(calls).toHaveLength(51);
    await compiled("v1");
    expect(calls).toHaveLength(52);
  });

  it.each([
    ["cancelled", true],
    ["already on its way", false],
  ])("drops the reply to older code when it is %s", async (_name, honourAbort) => {
    serve(honourAbort);
    const older = client.compile(request("old"));
    const newer = client.compile(request("new"));
    expect(calls[0].signal.aborted).toBe(true);
    calls[1].answer();
    calls[0].answer();
    expect(await newer).toEqual(reply("new"));
    expect(await older).toEqual({ status: "superseded" });
  });

  it("drops a running request when the newer code is in the cache", async () => {
    await compiled("known");
    const older = client.compile(request("old"));
    expect(await client.compile(request("known"))).toEqual(reply("known"));
    expect(await older).toEqual({ status: "superseded" });
  });

  it("reports a failed request and doesn't cache it", async () => {
    const failed = client.compile(request("a"));
    calls[0].answer(429);
    expect(await failed).toEqual({ status: "failed" });
    expect(await compiled("a")).toEqual(reply("a"));
  });

  it("gives up on a server that doesn't answer", async () => {
    vi.useFakeTimers();
    const outcome = client.compile(request("a"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await outcome).toEqual({ status: "failed" });
  });
});

describe("describeProblems", () => {
  const [error, warning] = [{ severity: "error" as const }, { severity: "warning" as const }];

  it.each([
    [[], "none", ""],
    [[warning], "warning", "1 warning"],
    [[error, error], "error", "2 errors"],
    [[warning, error, warning], "error", "1 error, 2 warnings"],
  ])("%j", (diagnostics, level, text) => {
    expect(describeProblems(diagnostics)).toEqual({ level, text });
  });
});
