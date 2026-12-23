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

    it("leaves out what can't run on TypeScript 7: ts-patch and the editor plugin", () => {
      const manifest = path.join(tmpDir, "package.json");
      const pkg = { name: "fixture", private: true, devDependencies: { typescript: "^7.1.2" } };
      fs.writeFileSync(manifest, JSON.stringify(pkg));
      const before = fs.readFileSync(path.join(tmpDir, "tsconfig.json"), "utf-8");

      const { status, output } = runCli(["init", "--yes", "--no-ai"], tmpDir, pm.env);

      expect(status, `init failed:\n${output}`).toBe(0);
      expect(output).toContain("can't run typesugar on TypeScript ^7.1.2");
      expect(pm.calls().some((c) => c.includes("@typesugar/transformer"))).toBe(true);
      expect(pm.calls().filter((c) => /ts-patch|typescript@/.test(c))).toEqual([]);
      // A `prepare` script that runs ts-patch would fail every `npm install`.
      expect(JSON.parse(fs.readFileSync(manifest, "utf-8")).scripts).toBeUndefined();
      expect(fs.readFileSync(path.join(tmpDir, "tsconfig.json"), "utf-8")).toBe(before);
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
