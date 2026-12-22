/**
 * Loads the built wrapper in a real tsserver, listed in a project's
 * tsconfig.json as an editor would find it.
 */
import { afterEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { TsServerClient } from "../../../integration/lib/tsserver-client.js";

const PACKAGES = path.resolve(__dirname, "../..");
const TSSERVER = path.join(path.dirname(require.resolve("typescript")), "tsserver.js");
const WRAPPER = "@typesugar/ts-plugin";
const ENGINE = "@typesugar/transformer/language-service";

const SOURCE = `import { staticAssert } from "typesugar";\nstaticAssert(false, "from the macro");\n`;

interface Diagnostic {
  start: { line: number; offset: number };
  text: string;
  category: string;
}

describe("the wrapper in tsserver", () => {
  let dir: string;
  let client: TsServerClient | undefined;

  afterEach(async () => {
    await client?.dispose();
    client = undefined;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const write = (file: string, content: string | object) => {
    const target = path.join(dir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, typeof content === "string" ? content : JSON.stringify(content));
    return target;
  };

  function project(plugin?: string): void {
    // tsserver reports real paths, and the OS temp directory can be a link.
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-ts-plugin-")));
    write("app/package.json", { name: "app", private: true });
    write("app/tsconfig.json", {
      compilerOptions: {
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "bundler",
        strict: true,
        skipLibCheck: true,
        types: [],
        plugins: plugin ? [{ name: plugin }] : [],
      },
      include: ["src"],
    });
    link("typesugar", "app/node_modules/typesugar");
  }

  function link(pkg: string, target: string): void {
    fs.mkdirSync(path.dirname(path.join(dir, target)), { recursive: true });
    fs.symlinkSync(path.join(PACKAGES, pkg), path.join(dir, target), "junction");
  }

  /** A copy of the wrapper, so that it finds the engine beside it: one that throws. */
  function brokenWrapper(root: string): void {
    const scope = `${root}/node_modules/@typesugar`;
    const built = (file: string) => fs.readFileSync(path.join(PACKAGES, "ts-plugin", file), "utf8");
    write(`${scope}/ts-plugin/package.json`, built("package.json"));
    write(`${scope}/ts-plugin/dist/index.js`, built("dist/index.js"));
    write(`${scope}/transformer/package.json`, { name: "@typesugar/transformer" });
    write(
      `${scope}/transformer/language-service/index.js`,
      `throw new Error("the engine is broken\\nRequire stack:");`
    );
  }

  async function diagnosticsOf(
    source: string,
    options: { probe?: string[]; globalPlugin?: string } = {}
  ): Promise<Diagnostic[]> {
    const file = write("app/src/main.ts", source);
    client = new TsServerClient({
      tsserverPath: TSSERVER,
      cwd: path.join(dir, "app"),
      pluginProbeLocations: (options.probe ?? ["app"]).map((p) => path.join(dir, p)),
      globalPlugins: options.globalPlugin ? [options.globalPlugin] : undefined,
    });
    client.notify("open", { file });
    return client.request<Diagnostic[]>("semanticDiagnosticsSync", { file });
  }

  it("expands macros when tsconfig.json lists it", async () => {
    project(WRAPPER);
    link("ts-plugin", "app/node_modules/@typesugar/ts-plugin");
    const diagnostics = await diagnosticsOf(SOURCE);
    expect(diagnostics.map((d) => d.text).join("\n")).toContain("from the macro");
    expect(diagnostics.map((d) => d.text).join("\n")).not.toContain("failed to load");
  });

  it("reports an engine that fails to load, with the reason, on the typesugar import", async () => {
    project(WRAPPER);
    brokenWrapper("app");
    const all = await diagnosticsOf(SOURCE);
    const diagnostics = all.filter((d) => d.text.includes("typesugar's editor plugin"));
    expect(diagnostics, JSON.stringify(all)).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      category: "error",
      start: { line: 1, offset: SOURCE.indexOf(`"typesugar"`) + 1 },
    });
    expect(diagnostics[0].text).toContain("failed to load");
    expect(diagnostics[0].text).toContain("the engine is broken");
    expect(diagnostics[0].text).not.toContain("Require stack");
  });

  it("keeps TypeScript's own errors and adds none to a file without typesugar", async () => {
    project(WRAPPER);
    brokenWrapper("app");
    const diagnostics = await diagnosticsOf(`export const n: number = "text";\n`);
    expect(diagnostics.map((d) => d.text)).toEqual([
      "Type 'string' is not assignable to type 'number'.",
    ]);
  });

  it("stays quiet when the project's own copy of the engine is active", async () => {
    project(ENGINE);
    link("transformer", "app/node_modules/@typesugar/transformer");
    brokenWrapper("extension");
    const diagnostics = await diagnosticsOf(SOURCE, {
      // As VS Code passes them: the extension's folder and its plugin.
      probe: ["app", "extension"],
      globalPlugin: WRAPPER,
    });
    expect(diagnostics.map((d) => d.text).join("\n")).toContain("from the macro");
    expect(diagnostics.map((d) => d.text).join("\n")).not.toContain("failed to load");
  });
});
