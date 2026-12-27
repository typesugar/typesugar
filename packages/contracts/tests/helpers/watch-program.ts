/**
 * `typesugar watch`'s program, one cycle at a time: a builder program over files
 * on disk, whose host keeps the SourceFile of an unchanged file, and the emitter
 * the CLI gives it.
 */

import * as ts from "typescript";
import * as path from "path";
import { macroTransformerFactory } from "../../../transformer/src/pipeline.js";
import { CrossFileEmitter } from "../../../transformer/src/cross-file-emit.js";

export class WatchProgram {
  private readonly out = new Map<string, string>();
  private readonly held = new Map<string, ts.SourceFile>();
  private builder: ts.EmitAndSemanticDiagnosticsBuilderProgram | undefined;
  private pending: ts.Diagnostic[] = [];
  private emitter = this.newEmitter();
  /** What the last cycle reports of the macros' errors, as `<file>: TS<code>`. */
  reported: string[] = [];

  constructor(
    public roots: readonly string[],
    /** Another object is what the CLI gives after an edit of `tsconfig.json`. */
    public options: ts.CompilerOptions
  ) {}

  private newEmitter(): CrossFileEmitter {
    return new CrossFileEmitter(() => this.pending.splice(0));
  }

  /** One cycle; the names of the files it emitted, in order, or expanded if it writes nothing. */
  cycle(emit?: (program: ts.Program) => ts.CustomTransformers): string[] {
    const host = ts.createCompilerHost(this.options);
    const read = host.getSourceFile.bind(host);
    host.getSourceFile = (name, ...rest) => {
      const text = host.readFile(name);
      const held = this.held.get(name);
      if (held && held.text === text) return held;
      const file = read(name, ...rest);
      if (file) {
        (file as { version?: string }).version = ts.sys.createHash!(file.text);
        this.held.set(name, file);
      }
      return file;
    };
    // The CLI's host watches the places an import could lead to.
    host.hasInvalidatedResolutions = () => true;
    const emitted: string[] = [];
    const program = (this.builder = ts.createEmitAndSemanticDiagnosticsBuilderProgram(
      this.roots,
      this.options,
      host,
      this.builder
    ));
    const writeFile: ts.WriteFileCallback = (name, text) => {
      if (!name.endsWith(".js")) return;
      this.out.set(path.basename(name, ".js"), text);
      emitted.push(path.basename(name, ".js"));
    };
    if (emit) {
      program.emit(undefined, writeFile, undefined, false, emit(program.getProgram()));
      return emitted;
    }
    const macros = macroTransformerFactory(program.getProgram(), {
      onDiagnostic: (d) => this.pending.push(d),
    });
    const before = this.emitter.around(macros);
    this.emitter.emit(
      program.getProgram(),
      (target) => program.emit(target, writeFile, undefined, false, { before }),
      this.options.incremental === true,
      (file) => {
        ts.transform(file, before, this.options).dispose();
        emitted.push(path.basename(file.fileName, ".ts"));
      }
    );
    this.reported = this.emitter
      .diagnostics()
      .map(({ file, code }) => `${path.basename(file?.fileName ?? "", ".ts")}: TS${code}`)
      .sort();
    return emitted;
  }

  /** Go on from what this one left behind, as another process does from `.tsbuildinfo`. */
  restart(): void {
    this.emitter = this.newEmitter();
  }

  /** The last output of `<name>.ts`. */
  codeOf(name: string): string {
    const code = this.out.get(name);
    if (code === undefined) throw new Error(`${name}.ts was never emitted`);
    return code;
  }
}
