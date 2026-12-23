/**
 * The packaged extension: builds the VSIX, unpacks it, and starts a TypeScript
 * server with it the way VS Code does. The bundled engine runs from the
 * extension's folder, so anything it can't find there is missing for users
 * although it resolves inside this repository.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "child_process";
import * as fs from "fs";
import { createRequire } from "module";
import * as os from "os";
import * as path from "path";
import { TsServerClient } from "../../../integration/lib/tsserver-client";

const PACKAGES = path.resolve(__dirname, "../..");
const require_ = createRequire(__filename);

type Packager = (options: { packagesDir?: string; outDir?: string }) => Promise<string>;
const loadPackager = async (): Promise<Packager> => {
  const script = "../scripts/package.mjs";
  return (await import(script)).packageExtension;
};

const FILES = {
  "tsconfig.json": JSON.stringify({
    compilerOptions: {
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "bundler",
      strict: true,
      skipLibCheck: true,
      types: [],
    },
    include: ["src"],
  }),
  "typesugar.config.ts": `export default { requiredGuard: "off" };\n`,
  "src/guarded.ts": `import "typesugar/required";
import { fieldNames } from "@typesugar/macros";

interface User { id: number; name: string }

export const columns = fieldNames<User>();
export const wrong: string = 1;
`,
  "src/unguarded.ts": `import { fieldNames } from "@typesugar/macros";
export const columns = fieldNames<{ id: number }>();
`,
};

describe("the packaged extension", () => {
  let dir: string;
  let vsixEntries: string[];
  let server: TsServerClient;

  const open = (file: string): string => {
    const full = path.join(dir, "project", file);
    server.notify("open", { file: full, fileContent: fs.readFileSync(full, "utf-8") });
    return full;
  };
  const diagnostics = (file: string) =>
    server.request<Array<{ code: number; start: { line: number } }>>(
      "semanticDiagnosticsSync",
      { file },
      120_000
    );

  beforeAll(async () => {
    // tsserver reports real paths, and macOS's temporary folder is a link.
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-vsix-test-")));
    const vsix = await (await loadPackager())({ outDir: dir });
    vsixEntries = execFileSync("unzip", ["-Z1", vsix], { encoding: "utf-8" }).trim().split("\n");
    execFileSync("unzip", ["-q", vsix, "-d", path.join(dir, "vsix")]);

    for (const [name, text] of Object.entries(FILES)) {
      const file = path.join(dir, "project", name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    }
    const modules = path.join(dir, "project/node_modules");
    fs.mkdirSync(path.join(modules, "@typesugar"), { recursive: true });
    fs.symlinkSync(path.join(PACKAGES, "typesugar"), path.join(modules, "typesugar"));
    for (const pkg of ["core", "macros"]) {
      fs.symlinkSync(path.join(PACKAGES, pkg), path.join(modules, "@typesugar", pkg));
    }

    // The plugin falls back to an engine in the `node_modules` that holds
    // TypeScript. A copy outside the repository leaves only the packaged one.
    const typescript = path.join(dir, "typescript/lib");
    fs.cpSync(path.dirname(require_.resolve("typescript/lib/tsserver.js")), typescript, {
      recursive: true,
      dereference: true,
    });

    server = new TsServerClient({
      tsserverPath: path.join(typescript, "tsserver.js"),
      cwd: path.join(dir, "project"),
      globalPlugins: ["@typesugar/ts-plugin"],
      pluginProbeLocations: [path.join(dir, "vsix/extension")],
    });
  }, 240_000);

  afterAll(async () => {
    await server?.dispose();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("holds the extension, its plugin and the engine, and nothing else", () => {
    expect(vsixEntries.filter((e) => e.startsWith("extension/")).sort()).toEqual([
      "extension/LICENSE.txt",
      "extension/changelog.md",
      "extension/dist/extension.js",
      "extension/icon.png",
      "extension/node_modules/@typesugar/transformer/language-service-bundled.cjs",
      "extension/node_modules/@typesugar/transformer/package.json",
      "extension/node_modules/@typesugar/ts-plugin/index.js",
      "extension/node_modules/@typesugar/ts-plugin/package.json",
      "extension/package.json",
      "extension/readme.md",
      "extension/syntaxes/typesugar-jsdoc.tmLanguage.json",
      "extension/syntaxes/typesugar-labels.tmLanguage.json",
      "extension/syntaxes/typesugar-units.tmLanguage.json",
      "extension/syntaxes/typesugar.tmLanguage.json",
    ]);
  });

  it("expands macros and reports errors at the source line", async () => {
    const file = open("src/guarded.ts");
    const position = FILES["src/guarded.ts"].indexOf("fieldNames<User>");
    expect(await server.request("_typesugar.expandMacro", { file, position }, 120_000)).toEqual({
      macroName: "fieldNames",
      expandedText: `["id", "name"]`,
    });
    expect((await diagnostics(file)).map((d) => [d.code, d.start.line])).toEqual([[2322, 7]]);
  }, 180_000);

  // The bundled engine can't load a config file yet (it looks for `cosmiconfig`
  // and `typescript` beside itself), so the editor also ignores the macro
  // packages approved there (PEP-055). When this passes, make it a plain `it`.
  it.fails(
    "reads the project's typesugar.config.ts",
    async () => {
      const found = await diagnostics(open("src/unguarded.ts"));
      expect(found.map((d) => d.code)).not.toContain(9705);
    },
    180_000
  );

  it("answers for the file that the config case uses", async () => {
    expect(await diagnostics(open("src/unguarded.ts"))).toBeInstanceOf(Array);
  }, 180_000);
});

describe("packaging without a built engine", () => {
  it("fails and writes no VSIX", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-vsix-test-"));
    try {
      for (const pkg of ["transformer", "ts-plugin"]) {
        fs.mkdirSync(path.join(dir, "packages", pkg), { recursive: true });
        const manifest = path.join(pkg, "package.json");
        fs.copyFileSync(path.join(PACKAGES, manifest), path.join(dir, "packages", manifest));
      }
      const packager = await loadPackager();
      await expect(
        packager({ packagesDir: path.join(dir, "packages"), outDir: dir })
      ).rejects.toThrow(/language-service-bundled\.cjs/);
      expect(fs.readdirSync(dir)).toEqual(["packages"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
