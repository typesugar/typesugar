/**
 * A file a macro read is saved, and the next request sees the new expansion
 * (PEP-067 Wave 1), in a REAL tsserver with the BUILT plugin. A stand-in host
 * can't show this: tsserver syncs its program through its project's dirty flag,
 * not the project version, and the file watcher that sets the flag may not have
 * fired yet when the request arrives.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { hasPluginBuild, TsServer, writePluginProbe } from "./tsserver-harness.js";

const TSCONFIG = {
  compilerOptions: {
    target: "ES2022",
    module: "ESNext",
    moduleResolution: "Bundler",
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    types: [],
  },
  include: ["src"],
};

describe.skipIf(!hasPluginBuild)("tsserver: a saved read file", () => {
  let root: string;
  let server: TsServer;
  let main: string;
  const write = (name: string, text: string): string => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };

  beforeAll(() => {
    // Outside packages/transformer, whose projects the plugin skips.
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-tss-reads-")));
    fs.mkdirSync(path.join(root, "node_modules/@typesugar"), { recursive: true });
    fs.symlinkSync(
      path.resolve(__dirname, "../../macros"),
      path.join(root, "node_modules/@typesugar/macros"),
      "junction"
    );
    // The program must have what is in the file. Data stays a call there, so the macro makes a cast.
    const macro = "node_modules/text-macros";
    write(
      `${macro}/package.json`,
      JSON.stringify({
        name: "text-macros",
        version: "1.0.0",
        exports: {
          ".": { types: "./index.d.ts", default: "./macros.cjs" },
          "./macros": "./macros.cjs",
        },
        typesugar: { macros: "./macros" },
      })
    );
    write(`${macro}/index.d.ts`, "export declare function textOf(file: string): string;\n");
    write(
      `${macro}/macros.cjs`,
      `const fs = require("fs"), path = require("path");
       exports.__typesugar_macros__ = [{ kind: "expression", name: "textOf", module: "text-macros", description: "",
         expand(ctx, call, [name]) {
           const file = path.resolve(path.dirname(ctx.sourceFile.fileName), name.text), f = ctx.factory;
           ctx.addDependency(file);
           if (!fs.existsSync(file)) { ctx.reportError(call, "textOf: no " + file); return call; }
           const value = f.createStringLiteral(fs.readFileSync(file, "utf-8"));
           return f.createAsExpression(value, f.createLiteralTypeNode(f.createStringLiteral(value.text)));
         } }];`
    );
    write(
      ".typesugarrc.json",
      JSON.stringify({ security: { allowedMacroPackages: ["text-macros"] } })
    );
    write("tsconfig.json", JSON.stringify(TSCONFIG));
    write("src/mode.txt", "one");
    main = write(
      "src/main.ts",
      `import { textOf } from "text-macros";\n` +
        `const mode = textOf("./mode.txt");\nexport const check: "one" = mode;\n`
    );
    // Changes mode.txt between the macro's read of it and whatever comes next.
    const hook = write(
      "hook.cjs",
      `const fs = require("fs"), path = require("path"), read = fs.readFileSync;
       const at = (name) => path.join(${JSON.stringify(root)}, name), mode = at("src/mode.txt");
       fs.readFileSync = function (file, ...rest) {
         const text = read.call(this, file, ...rest);
         if (String(file) !== mode) return text;
         if (fs.existsSync(at("replacement"))) fs.renameSync(at("replacement"), mode);
         if (fs.existsSync(at("delete"))) { fs.unlinkSync(at("delete")); fs.unlinkSync(mode); }
         return text;
       };`
    );
    vi.stubEnv("NODE_OPTIONS", `--require ${JSON.stringify(hook)}`);
    server = new TsServer(root, writePluginProbe(root));
    vi.unstubAllEnvs();
    server.open(main);
  });
  afterAll(async () => {
    await server.exit();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const errors = async () =>
    (await server.semanticDiagnostics(main)).filter((d) => d.category === "error");

  it("is seen by the next request, however soon it comes", async () => {
    expect(await errors()).toEqual([]);
    for (let i = 0; i < 10; i++) {
      write("src/mode.txt", `two${i}`);
      expect((await errors()).map((e) => e.text)).toEqual([
        `Type '"two${i}"' is not assignable to type '"one"'.`,
      ]);
      write("src/mode.txt", "one");
      expect(await errors()).toEqual([]);
    }
  }, 120_000);

  // The save can land after the plugin read the file and before the program is
  // rebuilt from it.
  it("is seen when it lands while a request is being answered", async () => {
    for (let delay = 0; delay < 200; delay += 10) {
      write("src/mode.txt", "during");
      const answering = errors();
      await new Promise((resolve) => setTimeout(resolve, delay));
      write("src/mode.txt", "one");
      await answering;
      expect(await errors(), `saved ${delay} ms into a request`).toEqual([]);
    }
  }, 120_000);

  it("is seen when an older file replaces it just after the macro read it", async () => {
    const replacement = write("replacement", "one");
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(replacement, old, old);
    write("src/mode.txt", "during");
    await errors();
    expect(fs.existsSync(replacement)).toBe(false);
    expect(await errors()).toEqual([]);
  }, 60_000);

  it("is missed when it is deleted just after the macro read it", async () => {
    write("delete", "");
    write("src/mode.txt", "one");
    // Different text, so that the macro reads it again.
    write("src/mode.txt", "during");
    await errors();
    expect(fs.existsSync(path.join(root, "delete"))).toBe(false);
    expect((await errors()).map((e) => e.text).join()).toMatch(/mode\.txt/);
    write("src/mode.txt", "one");
    expect(await errors()).toEqual([]);
  }, 60_000);

  it("doesn't rebuild the project on every request once a reader of it is gone", async () => {
    const other = write(
      "src/other.ts",
      `import { textOf } from "text-macros";\nexport const o = textOf("./mode.txt");\n`
    );
    const updates = () => server.log().match(/Starting updateGraphWorker/g)?.length ?? 0;
    // tsserver notices a new or deleted file a moment later.
    const settled = async (what: () => boolean) => {
      // Not vi.waitFor, which would try again after a request that failed.
      while (!what()) {
        await errors();
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    let before = updates();
    await settled(() => updates() > before);
    before = updates();
    fs.rmSync(other);
    await settled(() => updates() > before);
    write("src/mode.txt", "two");
    expect(await errors()).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await errors();
    before = updates();
    for (let i = 0; i < 5; i++) await errors();
    expect(updates()).toBe(before);
  }, 60_000);

  it("is seen when it is created", async () => {
    const late = write(
      "src/late.ts",
      `import { textOf } from "text-macros";\n` +
        `export const late: "now" = textOf("./late.txt");\n`
    );
    server.open(late);
    const lateErrors = async () =>
      (await server.semanticDiagnostics(late))
        .filter((d) => d.category === "error")
        .map((d) => d.text);
    expect((await lateErrors()).join()).toMatch(/late\.txt/);
    expect(server.log().includes("Transform error")).toBe(false);
    write("src/late.txt", "now");
    expect(await lateErrors()).toEqual([]);
  }, 60_000);
});
