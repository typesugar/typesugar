/** A unified diff of two texts, for `typesugar fix --dry-run`; `expand --diff` uses its line comparison. */

export type Line = { kind: " " | "-" | "+"; text: string };

const CONTEXT = 3;
/** Above this many cells the changed middle is shown as one replacement. */
const MAX_CELLS = 4_000_000;

export function diffLines(a: readonly string[], b: readonly string[]): Line[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail++;
  }
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);
  const same = (lines: readonly string[]): Line[] => lines.map((text) => ({ kind: " ", text }));

  const middle: Line[] = [];
  const width = y.length + 1;
  let i = 0;
  let j = 0;
  if (x.length * y.length <= MAX_CELLS) {
    // lcs[i * width + j]: the longest common subsequence of x[i..] and y[j..].
    const lcs = new Uint32Array((x.length + 1) * width);
    for (let p = x.length - 1; p >= 0; p--) {
      for (let q = y.length - 1; q >= 0; q--) {
        lcs[p * width + q] =
          x[p] === y[q]
            ? lcs[(p + 1) * width + q + 1] + 1
            : Math.max(lcs[(p + 1) * width + q], lcs[p * width + q + 1]);
      }
    }
    while (i < x.length && j < y.length) {
      if (x[i] === y[j]) {
        middle.push({ kind: " ", text: x[i++] });
        j++;
      } else if (lcs[(i + 1) * width + j] >= lcs[i * width + j + 1]) {
        middle.push({ kind: "-", text: x[i++] });
      } else {
        middle.push({ kind: "+", text: y[j++] });
      }
    }
  }
  while (i < x.length) middle.push({ kind: "-", text: x[i++] });
  while (j < y.length) middle.push({ kind: "+", text: y[j++] });
  return [...same(a.slice(0, head)), ...middle, ...same(a.slice(a.length - tail))];
}

/** Lines with their line breaks, so a missing one at the end is a difference. */
function linesOf(text: string): string[] {
  const lines: string[] = [];
  let start = 0;
  while (start < text.length) {
    const lf = text.indexOf("\n", start);
    const end = lf === -1 ? text.length : lf + 1;
    lines.push(text.slice(start, end));
    start = end;
  }
  return lines;
}

export function unifiedDiff(file: string, before: string, after: string): string {
  if (before === after) return "";
  const lines = diffLines(linesOf(before), linesOf(after));
  let out = `--- a/${file}\n+++ b/${file}\n`;
  let oldLine = 1;
  let newLine = 1;
  let i = 0;
  while (i < lines.length) {
    // The next hunk: changes no more than two contexts apart.
    let first = i;
    while (first < lines.length && lines[first].kind === " ") first++;
    if (first === lines.length) break;
    let last = first;
    for (let k = first; k < lines.length && k - last <= CONTEXT * 2; k++) {
      if (lines[k].kind !== " ") last = k;
    }
    const from = Math.max(i, first - CONTEXT);
    const to = Math.min(lines.length, last + 1 + CONTEXT);
    oldLine += from - i;
    newLine += from - i;
    const hunk = lines.slice(from, to);
    const olds = hunk.filter((l) => l.kind !== "+").length;
    const news = hunk.filter((l) => l.kind !== "-").length;
    // A side with no lines names the line before it.
    out += `@@ -${olds ? oldLine : oldLine - 1},${olds} +${news ? newLine : newLine - 1},${news} @@\n`;
    for (const { kind, text } of hunk) {
      out += kind + (text.endsWith("\n") ? text : `${text}\n\\ No newline at end of file\n`);
    }
    oldLine += olds;
    newLine += news;
    i = to;
  }
  return out;
}
