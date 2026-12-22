/**
 * A file a macro read is saved, and the next request sees the new expansion
 * (PEP-067 Wave 1), in a REAL tsserver with the BUILT plugin. A stand-in host
 * can't show this: tsserver syncs its program through its project's dirty flag,
 * not the project version, and the file watcher that sets the flag may not have
 * fired yet when the request arrives.
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
    write("tsconfig.json", JSON.stringify(TSCONFIG));
    write("src/mode.txt", "one");
    main = write(
      "src/main.ts",
      `import { includeStr } from "@typesugar/macros";\n` +
        `const mode = includeStr("./mode.txt");\nexport const check: "one" = mode;\n`
    );
    server = new TsServer(root, writePluginProbe(root));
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
});
