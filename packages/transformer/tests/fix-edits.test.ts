/** The parts of `typesugar fix` that decide what is written, without a check. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { applyEdits, editsConflict, Fixer, isWrittenBy, mapPosition, mayEdit } from "../src/fix.js";
import type { JsonDiagnostic } from "../src/json-output.js";
import { unifiedDiff } from "../src/unified-diff.js";

const edit = (start: number, end: number, newText = "x") => ({ start, end, newText });

describe("isWrittenBy", () => {
  it("tells whose text a position of the new text is in", () => {
    const a = edit(1, 3, "AAA");
    const b = edit(6, 6, "BB");
    const edits = [b, a];
    expect(applyEdits("0123456789", edits)).toBe("0AAA345BB6789");
    const at = (own: ReturnType<typeof edit>) =>
      [..."0AAA345BB6789"].flatMap((_, i) => (isWrittenBy([own], edits, i) ? [i] : []));
    expect(at(a)).toEqual([1, 2, 3]);
    expect(at(b)).toEqual([7, 8]);
    expect(isWrittenBy([], edits, 2)).toBe(false);
  });
});

describe("a round that adds an error", () => {
  let root: string;
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "ts-fixer-"));
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  // Each file has a digit on each of its lines.
  const position = (offset: number) => ({
    offset,
    line: (offset >> 1) + 1,
    column: (offset % 2) + 1,
  });
  const diagnostic = (file: string, offset: number, fixes: JsonDiagnostic["fixes"] = []) =>
    ({ file, code: "TS1", message: `${offset}`, start: position(offset), fixes }) as JsonDiagnostic;
  /** A fixer for files of the lines 0, 1, 2, …, and a warning on each whose fix adds 10. */
  function start(files: Record<string, number>, isGone = (_: string) => false) {
    const names = Object.keys(files).map((f) => path.join(root, f));
    const warnings: JsonDiagnostic[] = [];
    for (const [file, n] of Object.entries(files)) {
      const numbers = [...Array(n).keys()];
      fs.writeFileSync(path.join(root, file), numbers.map((i) => `${i}\n`).join(""));
      for (const i of numbers) {
        const edits = [{ file, start: position(2 * i), end: position(2 * i), newText: "1" }];
        const fix = { id: "ten", description: `${file} ${i}`, preferred: true, safe: true, edits };
        warnings.push(diagnostic(file, 2 * i, [fix]));
      }
    }
    const fixer = new Fixer(root, new Set(names), new Set());
    const isApplied = (w: JsonDiagnostic) =>
      fixer.applied.some((a) => a.fix.description === descriptionOf(w));
    const left = () => warnings.filter((w) => !isApplied(w) && !isGone(descriptionOf(w)));
    const untried = () => fixer.untried(left()).map((f) => [f.description, f.reason]);
    return { fixer, round: () => fixer.round(left()), untried };
  }
  const descriptionOf = (d: JsonDiagnostic) => d.fixes[0].description;
  const dropped = (fixer: Fixer) => fixer.rolledBack.map((r) => r.description);

  it("drops the fix that wrote the text with the error, and tries the others again", () => {
    const { fixer, round } = start({ "a.ts": 5 });
    expect(round()).toBe(5);
    expect(fixer.files.get(path.join(root, "a.ts"))!.text).toBe("10\n11\n12\n13\n14\n");
    fixer.rollBack([diagnostic("a.ts", 6)]);
    expect(dropped(fixer)).toEqual(["a.ts 2"]);
    expect(round()).toBe(4);
    expect(round()).toBe(0);
  });

  it("tries the fixes of the file with the error in halves, and the others with no wait", () => {
    const { fixer, round } = start({ "a.ts": 4, "b.ts": 1 });
    round();
    fixer.rollBack([diagnostic("a.ts", 2)]); // the end of a line, which no fix wrote
    expect(dropped(fixer)).toEqual([]);
    expect(round()).toBe(1); // b.ts
    expect(round()).toBe(2);
    fixer.rollBack([diagnostic("a.ts", 2)]);
    expect(round()).toBe(2); // the other half
    expect(round()).toBe(1);
    fixer.rollBack([diagnostic("a.ts", 2)]);
    expect(dropped(fixer)).toEqual(["a.ts 0"]);
    expect([round(), round()]).toEqual([1, 0]);
    expect(fixer.applied).toHaveLength(4);
  });

  it("tries all of the round's in halves when no fix touched that file", () => {
    const { fixer, round } = start({ "a.ts": 1, "b.ts": 1 });
    round();
    fixer.rollBack([diagnostic("c.ts", 0)]);
    expect(round()).toBe(1);
    expect(round()).toBe(1);
    fixer.rollBack([diagnostic("c.ts", 0)]);
    expect(dropped(fixer)).toEqual(["b.ts 0"]);
    expect(round()).toBe(0);
    expect(fixer.applied.map((a) => a.fix.description)).toEqual(["a.ts 0"]);
  });

  it("tries the only fix of that file by itself before it blames it", () => {
    const { fixer, round, untried } = start({ "a.ts": 1, "b.ts": 1 });
    round();
    fixer.rollBack([diagnostic("a.ts", 1)]); // from the fix in b.ts
    expect(dropped(fixer)).toEqual([]);
    expect(untried()).toEqual([
      ["a.ts 0", "a.ts(1,2): TS1: 1"],
      ["b.ts 0", undefined],
    ]);
    expect(round()).toBe(1);
    fixer.rollBack([diagnostic("a.ts", 1)]);
    expect(dropped(fixer)).toEqual(["b.ts 0"]);
    expect([round(), round()]).toEqual([1, 0]);
    expect(fixer.applied.map((a) => a.fix.description)).toEqual(["a.ts 0"]);
  });

  it("goes on past a group whose diagnostics are gone", () => {
    const gone = new Set<string>();
    const { fixer, round, untried } = start({ "a.ts": 3 }, (description) => gone.has(description));
    round();
    fixer.rollBack([diagnostic("a.ts", 1)]);
    expect(untried()).toHaveLength(3);
    gone.add("a.ts 0").add("a.ts 1");
    expect(untried().map(([description]) => description)).toEqual(["a.ts 2"]);
    expect(round()).toBe(1); // a.ts 2, in the second group
    expect(untried()).toEqual([]);
  });

  it("gives each group the error of its own files", () => {
    const { fixer, round, untried } = start({ "a.ts": 2, "b.ts": 2 });
    round();
    fixer.rollBack([diagnostic("b.ts", 5), diagnostic("a.ts", 1)]);
    const a = "a.ts(1,2): TS1: 1";
    const b = "b.ts(3,2): TS1: 5";
    expect(untried().map(([, reason]) => reason)).toEqual([a, a, b, b]);
  });

  /** A fixer for `text` with an error at each use, whose fix writes its name, by default at the top. */
  function startUses(
    text: string,
    uses: Array<{ at: number; name: string; id?: string; place?: number; to?: string }>
  ) {
    const file = path.join(root, "uses.ts");
    fs.writeFileSync(file, text);
    const lineOf = (offset: number) => text.slice(0, offset).split("\n").length;
    const errors = uses.map(({ at, name, id = "add-import", place = 0, to = "uses.ts" }) => {
      const start = { offset: place, line: lineOf(place), column: 1 };
      const edits = [{ file: to, start, end: start, newText: `/*${name}*/` }];
      const fix = { id, description: name, preferred: true, safe: true, edits };
      return {
        file: "uses.ts",
        code: "TS2304",
        message: name,
        start: { offset: at, line: lineOf(at), column: 1 },
        fixes: [fix],
      } as unknown as JsonDiagnostic;
    });
    const fixer = new Fixer(root, new Set([file]), new Set());
    const left = () =>
      errors.filter((e) => !fixer.applied.some((a) => a.fix.description === descriptionOf(e)));
    return { fixer, round: () => fixer.round(left()) };
  }

  /** An error in text no fix wrote. */
  const elsewhere = diagnostic("uses.ts", 99);

  it("tries the uses of one name together, on one line or several", () => {
    const { fixer, round } = startUses("\na a\na\nb\n", [
      { at: 1, name: "A" },
      { at: 3, name: "A" },
      { at: 5, name: "A" },
      { at: 7, name: "B" },
    ]);
    expect(round()).toBe(4);
    fixer.rollBack([elsewhere]);
    expect(round()).toBe(3);
    fixer.rollBack([elsewhere]);
    expect(dropped(fixer)).toEqual(["A", "A", "A"]);
    expect([round(), round()]).toEqual([1, 0]);
    expect(fixer.applied.map((a) => a.fix.description)).toEqual(["B"]);
  });

  it("tries like fixes of one line together", () => {
    const { fixer, round } = startUses("\nc c\nb\n", [
      { at: 1, name: "C", place: 1 },
      { at: 3, name: "C", place: 3 },
      { at: 5, name: "B" },
    ]);
    expect(round()).toBe(3);
    fixer.rollBack([elsewhere]);
    expect(round()).toBe(2);
    fixer.rollBack([elsewhere]);
    expect(dropped(fixer)).toEqual(["C", "C"]);
    expect([round(), round()]).toEqual([1, 0]);
  });

  it("drops like fixes of one line together when the error is in the text of one", () => {
    const { fixer, round } = startUses("\nc c\nb\n", [
      { at: 1, name: "C", place: 1 },
      { at: 3, name: "C", place: 3 },
      { at: 5, name: "B" },
    ]);
    round();
    fixer.rollBack([diagnostic("uses.ts", 8)]); // after /*B*/ and the line break
    expect(dropped(fixer)).toEqual(["C", "C"]);
    expect([round(), round()]).toEqual([1, 0]);
  });

  it("declares no instance in place while an @derive waits", () => {
    const { fixer, round } = startUses("a\nb\nc\n", [
      { at: 0, name: "derive", id: "add-derive" },
      { at: 2, name: "instance", id: "declare-derived-instance" },
      { at: 4, name: "other" },
    ]);
    const kept = () => fixer.applied.map((a) => a.fix.description);
    expect(round()).toBe(2); // the instance waits for the @derive
    fixer.rollBack([elsewhere]);
    expect(round()).toBe(1);
    expect(kept()).toEqual(["derive"]);
    round();
    round();
    expect(kept().sort()).toEqual(["derive", "instance", "other"]);
  });

  it("tries instances apart when one adds an error and the @derive can't be applied", () => {
    const { fixer, round } = startUses("a\nb\nc\n", [
      { at: 0, name: "derive", id: "add-derive", to: "../outside.ts" },
      { at: 2, name: "bad", id: "declare-derived-instance" },
      { at: 4, name: "good", id: "declare-derived-instance" },
    ]);
    expect(round()).toBe(2);
    fixer.rollBack([elsewhere]);
    expect(round()).toBe(1);
    fixer.rollBack([elsewhere]);
    expect(dropped(fixer)).toEqual(["bad"]);
    expect([round(), round()]).toEqual([1, 0]);
    expect(fixer.applied.map((a) => a.fix.description)).toEqual(["good"]);
  });

  it.each([
    ["before", { other: 4, instance: 2 }],
    ["after", { other: 2, instance: 4 }],
  ])("declares it after all when the @derive can't be applied: %s the others", (_, at) => {
    const { fixer, round } = startUses("a\nb\nc\n", [
      { at: 0, name: "derive", id: "add-derive", to: "../outside.ts" },
      ...[
        { at: at.other, name: "other" },
        { at: at.instance, name: "instance", id: "declare-derived-instance" },
      ].sort((a, b) => a.at - b.at),
    ]);
    expect(round()).toBe(2);
    fixer.rollBack([elsewhere]);
    expect([round(), round(), round()]).toEqual([1, 1, 0]);
    expect(fixer.applied.map((a) => a.fix.description).sort()).toEqual(["instance", "other"]);
  });
});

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
