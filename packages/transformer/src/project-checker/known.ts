import type * as ts from "typescript";
import type { Keep } from "@typesugar/core";

/** What was found about the files of a program, by file, and before an edit that a file can't see. */
export class Known {
  private readonly byFile = new Map<string, Map<string, unknown>>();

  readonly keep: Keep = (what, fileName, find) => {
    let known = this.byFile.get(fileName);
    if (!known) this.byFile.set(fileName, (known = new Map()));
    if (!known.has(what)) known.set(what, find());
    return known.get(what) as ReturnType<typeof find>;
  };

  has(what: string, fileName: string): boolean {
    return this.byFile.get(fileName)?.has(what) ?? false;
  }

  forget(what: string): void {
    for (const known of this.byFile.values()) known.delete(what);
  }

  /** `files`: those that can't see what is another since `last`. */
  takeFrom(last: Known, files: readonly ts.SourceFile[]): void {
    for (const { fileName } of files) {
      const known = last.byFile.get(fileName);
      if (known) this.byFile.set(fileName, known);
    }
  }
}
