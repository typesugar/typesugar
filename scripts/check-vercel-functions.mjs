#!/usr/bin/env node
/**
 * Load every built Vercel function in .vercel/output/functions and exercise it
 * once, so a bundle that crashes at import time (or on its first request)
 * fails the build instead of shipping as a 500 in production.
 *
 * This exists because the functions were once bundled as CJS, which empties
 * `import.meta` — `createRequire(import.meta.url)` in api/run.ts and in the
 * transformer's ESM dist then threw on cold start and every API route 500'd
 * in production while the deploy reported success.
 *
 * Each function runs as it does on Vercel: in its own process, from a copy
 * outside the repo (so it can't find the repo's node_modules), behind a real
 * HTTP server. `req.body` and `res.status()`/`res.json()` are added only if the
 * function's config asks for them, because Vercel does the same.
 *
 * Usage: node scripts/check-vercel-functions.mjs [outputDir]
 */

import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { spawnSync } from "child_process";
import { pathToFileURL } from "url";

const outputDir = resolve(process.argv[2] ?? ".vercel/output");
const functionsDir = join(outputDir, "functions/api");

if (!existsSync(functionsDir)) {
  console.error(`check-vercel-functions: no functions at ${functionsDir}`);
  process.exit(1);
}

const OPTION_CODE = `import { Some, type Option } from "@typesugar/fp";
const o: Option<number> = Some(1);
export const r = o.map((x) => x + 1);
`;

/**
 * One request per function: method and body, the status of a healthy reply, and
 * (`expect`, an expression over the reply `r`) what only a function with its
 * packages and TypeScript's lib files can answer.
 */
const PROBES = {
  compile: {
    method: "POST",
    body: { code: OPTION_CODE },
    status: 200,
    expect: `r.changed && !r.code.includes("o.map(") && r.diagnostics.length === 0`,
  },
  ls: {
    method: "POST",
    body: {
      method: "getDiagnostics",
      fileName: "input.ts",
      code: `${OPTION_CODE}export const xs = [1].map((x) => x + 1);\nexport const bad: number = "s";\n`,
    },
    status: 200,
    expect: `r.length === 1 && r[0].code === 2322`,
  },
  run: { method: "POST", body: { code: "console.log(1)" }, status: 403 },
};

const funcs = readdirSync(functionsDir).filter((d) => d.endsWith(".func"));
if (funcs.length === 0) {
  console.error("check-vercel-functions: no .func directories found");
  process.exit(1);
}

const isolated = mkdtempSync(join(tmpdir(), "vercel-functions-"));
let failed = 0;
for (const dir of funcs) {
  const name = dir.replace(/\.func$/, "");
  const funcDir = join(isolated, dir);
  cpSync(join(functionsDir, dir), funcDir, { recursive: true });
  const config = JSON.parse(readFileSync(join(funcDir, ".vc-config.json"), "utf8"));
  const entry = pathToFileURL(join(funcDir, config.handler)).href;
  const probe = PROBES[name] ?? { method: "GET" };

  const child = `
    import { createServer } from "node:http";
    const mod = await import(${JSON.stringify(entry)});
    const handler = mod.default?.default ?? mod.default;
    if (typeof handler !== "function") throw new Error("default export is not a function");
    const probe = ${JSON.stringify(probe)};
    const server = createServer(async (req, res) => {
      try {
        if (${config.shouldAddHelpers === true}) {
          let text = "";
          for await (const chunk of req) text += chunk;
          req.body = text ? JSON.parse(text) : undefined;
          req.query = {};
          res.status = (c) => ((res.statusCode = c), res);
          res.json = (b) => (res.end(JSON.stringify(b)), res);
          res.send = (b) => (res.end(b), res);
        }
        await handler(req, res);
      } catch (e) {
        console.error(e);
        process.exit(1);
      }
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    const reply = await fetch("http://127.0.0.1:" + server.address().port, {
      method: probe.method,
      headers: { "content-type": "application/json" },
      body: probe.body && JSON.stringify(probe.body),
    });
    const text = await reply.text();
    if (probe.status === undefined ? reply.status >= 500 : reply.status !== probe.status)
      throw new Error("expected status " + (probe.status ?? "below 500") + ", got " + reply.status + ": " + text);
    if (probe.expect && !new Function("r", "return " + probe.expect)(JSON.parse(text)))
      throw new Error("expected " + probe.expect + ", got " + text);
    console.log("status " + reply.status);
    process.exit(0);
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", child], {
    cwd: funcDir,
    encoding: "utf8",
    timeout: 60_000,
  });
  // api/compile.ts logs this when a macro package's registration was lost
  // (e.g. a side-effect import tree-shaken away): it still answers 200, but
  // every macro from that package silently falls through to its runtime stub.
  if (r.status === 0 && /MACRO REGISTRATION ERROR/.test(r.stderr)) {
    failed++;
    console.error(`FAIL api/${name} (loads, but macros are missing)`);
    console.error(r.stderr.trim().split("\n").slice(0, 30).join("\n"));
  } else if (r.status === 0) {
    console.log(`ok   api/${name} (${r.stdout.trim().split("\n").pop()})`);
  } else {
    failed++;
    console.error(`FAIL api/${name}`);
    console.error(
      (r.stderr || r.stdout || String(r.error)).trim().split("\n").slice(0, 20).join("\n")
    );
  }
}

rmSync(isolated, { recursive: true });

if (failed > 0) {
  console.error(`\n${failed} of ${funcs.length} Vercel functions failed to load.`);
  process.exit(1);
}
console.log(`\nAll ${funcs.length} Vercel functions load and respond.`);
