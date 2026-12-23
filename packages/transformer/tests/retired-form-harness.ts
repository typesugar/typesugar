/**
 * What the tests of a retired form (TS9232) share: its warnings, and what its
 * fix makes of a file.
 */
import { expect } from "vitest";
import { applyEdits, editsConflict } from "../src/fix.js";
import { transformCode } from "../src/pipeline.js";
import type { DiagnosticFix } from "@typesugar/core";

let files = 0;
export function transform(code: string) {
  // Inside a package, so that imports resolve from it.
  const fileName = new URL(`./retired-${files++}.virtual.ts`, import.meta.url).pathname;
  const result = transformCode(code, { fileName });
  return {
    code: result.code,
    retired: result.diagnostics.filter((d) => d.code === 9232),
    others: result.diagnostics.filter((d) => d.code !== 9232).map((d) => d.message),
  };
}

function apply(code: string, { edits }: DiagnosticFix) {
  // `typesugar fix` skips a fix whose own edits touch.
  const clashes = edits.filter((a, i) => edits.slice(i + 1).some((b) => editsConflict(a, b)));
  expect(clashes).toEqual([]);
  return applyEdits(code, edits);
}

/** The messages for `code`, and `code` after the fix of each in turn. */
export function fixed(code: string) {
  const messages: string[] = [];
  let text = code;
  for (;;) {
    const { retired } = transform(text);
    const next = retired.find((d) => d.data?.fixes.some((f) => f.preferred && f.safe));
    messages.push(...(text === code ? retired.map((d) => d.data!.message) : []));
    if (!next || messages.length > 9) return { messages, text };
    text = apply(text, next.data!.fixes[0]);
  }
}

/** `code` reports `messages`, its fix gives `expected`, and both compile to the same code but for `ignored`. */
export function check(code: string, messages: string[], expected: string, ignored?: RegExp) {
  const result = fixed(code);
  expect(result).toEqual({ messages, text: expected });
  const [before, after] = [transform(code), transform(expected)];
  expect(after.retired).toEqual([]);
  expect(after.others).toEqual(before.others);
  const compiled = ({ code }: typeof before) => squeeze(ignored ? code.replace(ignored, "") : code);
  expect(compiled(after)).toBe(compiled(before));
}

/** Without what stays of a retired form in the code (comments, the directive, `void 0;` for a call), and the file's name. */
const squeeze = (code: string) =>
  code
    .replace(/retired-\d+\.virtual/g, "")
    .replace(/\/\*\*.*?\*\/|^"use extension";|void 0;/gs, "")
    .replace(/\s+/g, " ")
    .trim();

/** `code` reports `message` without a fix; returns the help. */
export function unfixed(code: string, message: string) {
  const { retired } = transform(code);
  expect(retired.map((d) => [d.data!.message, d.data!.fixes])).toEqual([[message, []]]);
  return retired[0].data!.help;
}
