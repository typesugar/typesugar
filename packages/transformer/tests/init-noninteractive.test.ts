/**
 * `typesugar init` non-interactive mode (PEP-058 Wave 10).
 *
 * These drive the REAL CLI as a subprocess with stdin closed, because that is
 * the only way to reproduce the bug they pin: before this, `init` in a
 * pipe/CI/agent context blocked forever on its first prompt — the worst
 * failure mode available, since it is indistinguishable from a slow install.
 *
 * A tool that scaffolds AI-assistant context (Wave 6) must itself be runnable
 * *by* an AI assistant.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync, execFile } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";

const cliPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "dist", "cli.js");

const hasBuild = fs.existsSync(cliPath);

/** Run the CLI with stdin closed — i.e. exactly how CI or an agent runs it. */
function runCli(
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env
): { status: number; output: string } {
  try {
    const output = execFileSync(process.execPath, [cliPath, ...args], {
      cwd,
      env,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"], // stdin: ignore → not a TTY
      timeout: 60_000,
    });
    return { status: 0, output };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string; signal?: string };
    if (e.signal === "SIGTERM") {
      throw new Error("CLI timed out — it is still blocking on a prompt with no TTY");
    }
    return { status: e.status ?? 1, output: (e.stdout ?? "") + (e.stderr ?? "") };
  }
}

/**
 * `init` installs packages (`npm install --save-dev ...`) and runs `npx
 * ts-patch install`: real network installs, 10-45 s and flaky. These tests
 * check what `init` decides and writes, so `npm`/`npx` on PATH are stand-ins
 * that record their arguments and succeed.
 */
function fakePackageManager(dir: string): { env: NodeJS.ProcessEnv; calls(): string[] } {
  const bin = path.join(dir, ".fake-bin");
  const log = path.join(dir, ".fake-bin-calls");
  fs.mkdirSync(bin);
  for (const tool of ["npm", "npx"]) {
    const script = path.join(bin, tool);
    fs.writeFileSync(script, `#!/bin/sh\necho "${tool} $*" >> "${log}"\n`);
    fs.chmodSync(script, 0o755);
  }
  return {
    env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}` },
    calls: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf-8").trim().split("\n") : []),
  };
}

describe.skipIf(!hasBuild || process.platform === "win32")(
  "typesugar init — non-interactive",
  () => {
    let tmpDir: string;
    let pm: ReturnType<typeof fakePackageManager>;

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-init-ni-"));
      pm = fakePackageManager(tmpDir);
      fs.writeFileSync(
        path.join(tmpDir, "package.json"),
        JSON.stringify({ name: "fixture", version: "1.0.0", private: true }, null, 2)
      );
      fs.writeFileSync(
        path.join(tmpDir, "tsconfig.json"),
        JSON.stringify({ compilerOptions: { target: "ES2020" } }, null, 2)
      );
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it("without --yes and without a TTY: fails FAST with an actionable message (never hangs)", () => {
      const { status, output } = runCli(["init"], tmpDir, pm.env);

      expect(status).not.toBe(0);
      expect(output).toContain("not a TTY");
      // It must tell you the way out, not just complain.
      expect(output).toContain("--yes");
    });

    it("rejects an invalid --persona instead of silently guessing", () => {
      const { status, output } = runCli(["init", "--yes", "--persona", "wizard"], tmpDir, pm.env);

      expect(status).not.toBe(0);
      expect(output).toContain("Invalid --persona");
      expect(output).toContain("app-developer");
    });

    it("--yes --no-ai runs end to end with no TTY and configures the project", () => {
      const { status, output } = runCli(["init", "--yes", "--no-ai"], tmpDir, pm.env);

      expect(status, `init failed:\n${output}`).toBe(0);

      // The persona question answered itself with the safe default.
      expect(output).toContain("app-developer");

      // It installed the app-developer packages and patched TypeScript.
      const calls = pm.calls();
      expect(calls.some((c) => /^npm install --save-dev .*@typesugar\/transformer/.test(c))).toBe(
        true
      );
      expect(calls).toContain("npx ts-patch install -s");
      // This project has no TypeScript, and its editor and ts-patch run one.
      expect(calls.join("\n")).toMatch(/ typescript@6( |$)/m);

      // And it actually did the work.
      const tsconfig = fs.readFileSync(path.join(tmpDir, "tsconfig.json"), "utf-8");
      expect(tsconfig).toContain("@typesugar/transformer");

      // --no-ai was honored.
      expect(fs.existsSync(path.join(tmpDir, "AGENTS.md"))).toBe(false);
    });

    describe("by the project's TypeScript", () => {
      type Manifest = { scripts?: object; dependencies?: object; devDependencies?: object };
      const manifest = () => path.join(tmpDir, "package.json");
      const tsconfig = () => path.join(tmpDir, "tsconfig.json");
      const writeManifest = (pkg: Manifest) =>
        fs.writeFileSync(manifest(), JSON.stringify({ name: "fixture", private: true, ...pkg }));
      const tsPatchCalls = () => pm.calls().filter((c) => /ts-patch|typescript@/.test(c));
      const scripts = () => JSON.parse(fs.readFileSync(manifest(), "utf-8")).scripts;
      const fakeNpm = () => path.join(tmpDir, ".fake-bin", "npm");
      const typescriptDir = () => path.join(tmpDir, "node_modules", "typescript");
      const install = (version: string) => {
        fs.mkdirSync(typescriptDir(), { recursive: true });
        const pkg = JSON.stringify({ name: "typescript", version });
        fs.writeFileSync(path.join(typescriptDir(), "package.json"), pkg);
      };
      /** Make the stand-in `npm` install TypeScript, as the real one does with every install. */
      const npmInstalls = (version: string) => {
        const pkg = JSON.stringify({ name: "typescript", version });
        const dir = typescriptDir();
        fs.appendFileSync(fakeNpm(), `mkdir -p "${dir}"\necho '${pkg}' > "${dir}/package.json"\n`);
      };
      const init = () => {
        const { status, output } = runCli(["init", "--yes", "--no-ai"], tmpDir, pm.env);
        expect(status, `init failed:\n${output}`).toBe(0);
        return output;
      };

      it.each(["^7.1.2", "^5.9.3"])("%s: leaves out ts-patch and the editor plugin", (range) => {
        writeManifest({ devDependencies: { typescript: range } });
        const before = fs.readFileSync(tsconfig(), "utf-8");

        expect(init()).toContain(`This project's TypeScript is ${range}`);

        expect(pm.calls().some((c) => c.includes("@typesugar/transformer"))).toBe(true);
        expect(tsPatchCalls()).toEqual([]);
        // A `prepare` script that runs ts-patch would fail every `npm install`.
        expect(scripts()).toBeUndefined();
        expect(fs.readFileSync(tsconfig(), "utf-8")).toBe(before);
      });

      it("7: writes a missing tsconfig.json without plugins", () => {
        writeManifest({ devDependencies: { typescript: "^7.1.2" } });
        fs.rmSync(tsconfig());
        expect(init()).toContain("Created tsconfig.json");
        expect(JSON.parse(fs.readFileSync(tsconfig(), "utf-8")).compilerOptions).not.toHaveProperty(
          "plugins"
        );
      });

      it.each([
        ["alone", "ts-patch install -s", undefined],
        ["with others", "ts-patch install -s && husky && echo", { prepare: "husky && echo" }],
      ])("7: takes the ts-patch of an earlier init out of prepare, %s", (_, prepare, left) => {
        writeManifest({
          scripts: { prepare, build: "tspc" },
          devDependencies: { typescript: "^7.1.2", "ts-patch": "^4.0.1" },
        });
        const output = init();
        expect(scripts()).toEqual({ ...left, build: "tspc" });
        expect(output).toMatch(/run ts-patch, which can't run typesugar here: build\n/);
        expect(output).toContain(
          "You can remove what needs TypeScript 6: ts-patch in package.json"
        );
      });

      it.each([
        ["nothing", "latest", undefined],
        ["6", "^7.1.2", "6.0.3"],
      ])("does so too when the install brings 7 where %s was", (_, range, before) => {
        writeManifest({
          scripts: { prepare: "ts-patch install -s" },
          devDependencies: { typescript: range, "ts-patch": "^4.0.1" },
        });
        if (before) install(before);
        npmInstalls("7.1.2");
        // As Yarn 1 and bun do for an added package, and npm for a plain install.
        fs.appendFileSync(
          fakeNpm(),
          `if grep -q "ts-patch install" "${manifest()}"; then exit 1; fi\n`
        );
        init();
        expect(scripts()).toEqual({});
        expect(pm.calls().join("\n")).not.toMatch(/npm install.*ts-patch/);
      });

      it.each([
        ["one it doesn't touch", "husky && ts-patch install -s", 0o644],
        ["one it can't write", "ts-patch install -s", 0o444],
      ])("7: stops at a failing install and names its script: %s", (_, prepare, mode) => {
        writeManifest({
          scripts: { prepare },
          devDependencies: { typescript: "^7.1.2", "ts-patch": "^4.0.1" },
        });
        fs.chmodSync(manifest(), mode);
        fs.appendFileSync(fakeNpm(), "exit 1\n");
        const { status, output } = runCli(["init", "--yes", "--no-ai"], tmpDir, pm.env);
        expect(status).toBe(1);
        expect(pm.calls().filter((c) => c.startsWith("npm install"))).toHaveLength(1);
        expect(output).toContain("which can't run typesugar here: prepare\n");
        expect(scripts()).toEqual({ prepare });
      });

      it("names the ts-patch of the workspace that has the TypeScript", () => {
        writeManifest({
          scripts: { prepare: "ts-patch install -s" },
          devDependencies: { typescript: "^7.1.2" },
        });
        install("7.1.2");
        const inside = path.join(tmpDir, "packages", "a");
        fs.mkdirSync(inside, { recursive: true });
        fs.writeFileSync(path.join(inside, "package.json"), '{"name":"a"}');
        const { output } = runCli(["init", "--yes", "--no-ai"], inside, pm.env);
        expect(output).toContain("typesugar here: prepare (in ../../package.json)");
        expect(tsPatchCalls()).toEqual([]);
      });

      it("takes a TypeScript that only another package asked for as none", () => {
        writeManifest({ dependencies: { "some-macros": "^1.0.0" } });
        install("7.1.2");
        init();
        expect(tsPatchCalls().join("\n")).toContain(" typescript@6");
        expect(tsPatchCalls()).toContain("npx ts-patch install -s");
      });

      it("doesn't count what a folder above the installed TypeScript asks for", () => {
        writeManifest({ devDependencies: { typescript: "^5.4.0" } });
        const app = path.join(tmpDir, "app");
        fs.mkdirSync(path.join(app, "node_modules", "typescript"), { recursive: true });
        fs.writeFileSync(
          path.join(app, "node_modules/typescript/package.json"),
          '{"version":"7.1.2"}'
        );
        fs.writeFileSync(path.join(app, "package.json"), '{"name":"app"}');
        expect(runCli(["init", "--yes", "--no-ai"], app, pm.env).status).toBe(0);
        expect(tsPatchCalls().join("\n")).toContain(" typescript@6");
      });

      it.each([
        ["latest", "7.1.2", false],
        [">=6.0.0 <8", "6.0.3", true],
      ])("%s: decides by what the install brings, %s", (range, installed, patches) => {
        writeManifest({ devDependencies: { typescript: range } });
        npmInstalls(installed);
        const output = init();
        expect(tsPatchCalls()).toEqual(
          patches ? ["npm install --save-dev ts-patch", "npx ts-patch install -s"] : []
        );
        expect(output.includes(`This project's TypeScript is ${installed}`)).toBe(!patches);
        expect(fs.readFileSync(tsconfig(), "utf-8").includes("language-service")).toBe(patches);
      });
    });

    it("fails, and configures nothing, when a package install fails", () => {
      const npm = path.join(tmpDir, ".fake-bin", "npm");
      fs.writeFileSync(npm, "#!/bin/sh\nexit 1\n");
      const before = fs.readFileSync(path.join(tmpDir, "tsconfig.json"), "utf-8");

      const { status, output } = runCli(["init", "--yes", "--no-ai"], tmpDir, pm.env);

      expect(status).toBe(1);
      expect(output).toContain("npm install");
      expect(output).not.toContain("Setup complete");
      expect(fs.readFileSync(path.join(tmpDir, "tsconfig.json"), "utf-8")).toBe(before);
    });

    it("--yes --ai scaffolds the AI context with no TTY", () => {
      const { status, output } = runCli(
        ["init", "--yes", "--ai", "--persona", "end-user"],
        tmpDir,
        pm.env
      );

      expect(status, `init failed:\n${output}`).toBe(0);
      expect(output).toContain("end-user");

      const agents = path.join(tmpDir, "AGENTS.md");
      expect(fs.existsSync(agents)).toBe(true);
      expect(fs.readFileSync(agents, "utf-8")).toContain("typesugar:begin");
      expect(fs.existsSync(path.join(tmpDir, ".claude", "skills", "typesugar", "SKILL.md"))).toBe(
        true
      );
    });
  }
);

describe.skipIf(!hasBuild)("typesugar create — non-interactive", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "typesugar-create-ni-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("with no args and no TTY: fails fast telling you which args to pass", () => {
    const { status, output } = runCli(["create"], tmpDir);

    expect(status).not.toBe(0);
    expect(output).toContain("not a TTY");
    expect(output).toContain("app|library|macro-plugin");
  });

  it("with args: scaffolds without prompting", () => {
    const { status, output } = runCli(["create", "app", "demo"], tmpDir);

    expect(status, `create failed:\n${output}`).toBe(0);
    expect(fs.existsSync(path.join(tmpDir, "demo", "package.json"))).toBe(true);
  });
});
