/** The parts of `typesugar fix` that decide what is written, without a check. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { applyEdits, editsConflict, mapPosition, mayEdit } from "../src/fix.js";
import { unifiedDiff } from "../src/unified-diff.js";

const edit = (start: number, end: number, newText = "x") => ({ start, end, newText });

describe("editsConflict", () => {
  it("is true for ranges that overlap, and for an insertion that touches one", () => {
    expect(editsConflict(edit(0, 5), edit(4, 8))).toBe(true);
    expect(editsConflict(edit(0, 9), edit(4, 5))).toBe(true);
    expect(editsConflict(edit(2, 2), edit(0, 5))).toBe(true);
    expect(editsConflict(edit(0, 5), edit(5, 5))).toBe(true);
  });

  it("is false for neighbours and separate places", () => {
    expect(editsConflict(edit(0, 5), edit(5, 8))).toBe(false);
    expect(editsConflict(edit(1, 1), edit(2, 2))).toBe(false);
  });

  it("lets two insertions share a place unless they import one module", () => {
    const a = `import { a } from "m";\n`;
    expect(editsConflict(edit(0, 0, a), edit(0, 0, `import { b } from "n";\n`))).toBe(false);
    expect(editsConflict(edit(0, 0, a), edit(0, 0, `import { b } from "m";\n`))).toBe(true);
    expect(editsConflict(edit(9, 9, ", b"), edit(9, 9, ", c"))).toBe(false);
  });
});

describe("applyEdits", () => {
  it("applies in position order, keeping the order of insertions in one place", () => {
    expect(applyEdits("abcdef", [edit(4, 5, "E"), edit(1, 1, "1"), edit(1, 1, "2")])).toBe(
      "a12bcdEf"
    );
  });
});

describe("mapPosition", () => {
  it("moves a position past the edits before it, and leaves the ones after", () => {
    const edits = [edit(2, 2, "abc"), edit(5, 8, "x"), edit(20, 20, "y")];
    expect([0, 1, 4, 10, 25].map((at) => mapPosition(edits, at))).toEqual([0, 1, 7, 11, 27]);
  });
});

describe("mayEdit", () => {
  let dir: string;
  const write = (rel: string) => {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "");
    return file;
  };
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "ts-may-edit-"));
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("allows the project's own files", () => {
    expect(mayEdit(write("app/src/a.ts"), path.join(dir, "app"), new Set())).toBe(true);
    const shared = write("shared/b.ts");
    expect(mayEdit(shared, path.join(dir, "app"), new Set([shared]))).toBe(true);
  });

  it("refuses files outside it, installed packages and declaration files", () => {
    const app = path.join(dir, "app");
    const outside = write("other/c.ts");
    expect(mayEdit(outside, app, new Set())).toBe(false);
    const installed = write("app/node_modules/p/i.ts");
    expect(mayEdit(installed, app, new Set([installed]))).toBe(false);
    expect(mayEdit(write("app/src/d.d.ts"), app, new Set())).toBe(false);
    expect(mayEdit(path.join(app, "missing.ts"), app, new Set())).toBe(false);
  });

  it("refuses a link that leads outside or into an installed package", () => {
    const app = path.join(dir, "app");
    const out = path.join(app, "src", "out.ts");
    fs.symlinkSync(write("other/linked.ts"), out);
    expect(mayEdit(out, app, new Set())).toBe(false);
    const dep = path.join(app, "src", "dep.ts");
    fs.symlinkSync(write("app/node_modules/p/linked.ts"), dep);
    expect(mayEdit(dep, app, new Set([dep]))).toBe(false);
  });
});

describe("unifiedDiff", () => {
  it("shows changes with three lines of context, in separate hunks", () => {
    const before = Array.from({ length: 20 }, (_, i) => `l${i + 1}\n`).join("");
    const after = before.replace("l2\n", "L2\n").replace("l18\n", "l18\nnew\n");
    expect(unifiedDiff("a.ts", before, after)).toBe(
      "--- a/a.ts\n+++ b/a.ts\n" +
        "@@ -1,5 +1,5 @@\n l1\n-l2\n+L2\n l3\n l4\n l5\n" +
        "@@ -16,5 +16,6 @@\n l16\n l17\n l18\n+new\n l19\n l20\n"
    );
  });

  it("marks a missing line break at the end", () => {
    expect(unifiedDiff("a.ts", "a", "a\n")).toBe(
      "--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,1 @@\n-a\n\\ No newline at end of file\n+a\n"
    );
  });

  it("is empty for the same text", () => {
    expect(unifiedDiff("a.ts", "a\n", "a\n")).toBe("");
  });
});
