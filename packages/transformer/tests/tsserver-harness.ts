/**
 * A REAL tsserver with the BUILT typesugar plugin loaded globally, for tests
 * of behaviour that only exists there (project discovery, the plugin's
 * diagnostics as an editor receives them).
 *
 * Build first: `pnpm --filter @typesugar/transformer build`.
 */

import { spawn, type ChildProcessWithoutNullStreams } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const pluginPath = path.join(pkgRoot, "dist", "language-service.cjs");
export const hasPluginBuild = fs.existsSync(pluginPath);
// A project's TypeScript, as an editor runs it: the package's own has no tsserver.
const tsserverPath = createRequire(path.join(pkgRoot, "../../package.json")).resolve(
  "typescript/lib/tsserver.js"
);

/**
 * Write the probe package (`<root>/probe/node_modules/typesugar-ls-probe`)
 * that loads the built plugin; returns the probe location to pass to
 * {@link TsServer}.
 */
export function writePluginProbe(root: string): string {
  const probeDir = path.join(root, "probe");
  const pkg = path.join(probeDir, "node_modules", "typesugar-ls-probe");
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(
    path.join(pkg, "package.json"),
    JSON.stringify({ name: "typesugar-ls-probe", main: "index.js" })
  );
  fs.writeFileSync(
    path.join(pkg, "index.js"),
    `const m = require(${JSON.stringify(pluginPath)});\n` +
      `module.exports = typeof m === "function" ? m : m.default;\n`
  );
  return probeDir;
}

/** The settings of a project that has only what its files import. */
export const COMPILER_OPTIONS = {
  target: "ES2022",
  module: "ESNext",
  moduleResolution: "Bundler",
  strict: true,
  skipLibCheck: true,
  noEmit: true,
  types: [],
};

/**
 * Write an installed package `name` with one expression macro, `macro`, and let the project at
 * `root` run it. `types` declares it; `expand` is the source of its method, which may use `fs`
 * and `path`.
 */
export function writeMacroPackage(
  root: string,
  { name, macro, types, expand }: { name: string; macro: string; types: string; expand: string }
): void {
  const dir = path.join(root, "node_modules", name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({
      name,
      version: "1.0.0",
      exports: {
        ".": { types: "./index.d.ts", default: "./macros.cjs" },
        "./macros": "./macros.cjs",
      },
      typesugar: { macros: "./macros" },
    })
  );
  fs.writeFileSync(path.join(dir, "index.d.ts"), types);
  fs.writeFileSync(
    path.join(dir, "macros.cjs"),
    `const fs = require("fs"), path = require("path");
     exports.__typesugar_macros__ = [{
       kind: "expression", name: ${JSON.stringify(macro)}, module: ${JSON.stringify(name)}, description: "",
       ${expand}
     }];`
  );
  fs.writeFileSync(
    path.join(root, ".typesugarrc.json"),
    JSON.stringify({ security: { allowedMacroPackages: [name] } })
  );
}

/** A diagnostic as tsserver's `semanticDiagnosticsSync` returns it. */
export interface ProtocolDiagnostic {
  text: string;
  code: number;
  category: string;
  start: { line: number; offset: number };
  end: { line: number; offset: number };
}

/** A tsserver session with the built plugin loaded globally. */
export class TsServer {
  private child: ChildProcessWithoutNullStreams;
  private seq = 0;
  private buffer = Buffer.alloc(0);
  private pending = new Map<number, (body: unknown, failure?: string) => void>();
  readonly logFile: string;

  constructor(root: string, probeDir: string) {
    this.logFile = path.join(root, "tsserver.log");
    this.child = spawn(
      process.execPath,
      [
        "--max-old-space-size=1024",
        tsserverPath,
        "--globalPlugins",
        "typesugar-ls-probe",
        "--pluginProbeLocations",
        probeDir,
        "--logVerbosity",
        "normal",
        "--logFile",
        this.logFile,
        "--disableAutomaticTypingAcquisition",
      ],
      { cwd: root, stdio: ["pipe", "pipe", "pipe"] }
    );
    this.child.stdout.on("data", (chunk: Buffer) => this.onData(chunk));
    this.child.stderr.on("data", () => {});
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const header = this.buffer.indexOf("\r\n\r\n");
      if (header < 0) return;
      const length = Number(
        /Content-Length: (\d+)/.exec(this.buffer.subarray(0, header).toString())?.[1]
      );
      const start = header + 4;
      if (this.buffer.length < start + length) return;
      const message = JSON.parse(this.buffer.subarray(start, start + length).toString()) as {
        type: string;
        request_seq?: number;
        success?: boolean;
        message?: string;
        body?: unknown;
      };
      this.buffer = this.buffer.subarray(start + length);
      if (message.type === "response" && message.request_seq !== undefined) {
        // tsserver answers a request that threw with no body.
        const failure = message.success === false ? (message.message ?? "failed") : undefined;
        this.pending.get(message.request_seq)?.(message.body, failure);
        this.pending.delete(message.request_seq);
      }
    }
  }

  private send(command: string, args: object): number {
    const seq = ++this.seq;
    this.child.stdin.write(
      JSON.stringify({ seq, type: "request", command, arguments: args }) + "\n"
    );
    return seq;
  }

  open(file: string): void {
    this.send("open", { file });
  }

  change(file: string, insertString: string): void {
    this.send("change", { file, line: 1, offset: 1, endLine: 1, endOffset: 1, insertString });
  }

  /** Replace `from` with `to` in an open file whose current text is `text`, without saving it. */
  replace(file: string, text: string, from: string, to: string): void {
    const before = text.slice(0, text.indexOf(from)).split("\n");
    const line = before.length;
    const offset = before[line - 1].length + 1;
    const end = { endLine: line, endOffset: offset + from.length };
    this.send("change", { file, line, offset, ...end, insertString: to });
  }

  /** The file's semantic diagnostics, once tsserver answers. */
  semanticDiagnostics(file: string): Promise<ProtocolDiagnostic[]> {
    const seq = this.send("semanticDiagnosticsSync", { file });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no answer for ${file}`)), 60_000);
      this.pending.set(seq, (body, failure) => {
        clearTimeout(timer);
        if (failure !== undefined) reject(new Error(`tsserver failed: ${failure}`));
        else resolve((body as ProtocolDiagnostic[]) ?? []);
      });
    });
  }

  /** The file's semantic diagnostics' text, once tsserver answers. */
  async diagnostics(file: string): Promise<string> {
    return (await this.semanticDiagnostics(file)).map((d) => d.text).join("\n");
  }

  async exit(): Promise<void> {
    const closed = new Promise((resolve) => this.child.on("close", resolve));
    this.send("exit", {});
    const timer = setTimeout(() => this.child.kill("SIGKILL"), 5_000);
    await closed;
    clearTimeout(timer);
  }

  log(): string {
    return fs.existsSync(this.logFile) ? fs.readFileSync(this.logFile, "utf-8") : "";
  }
}
