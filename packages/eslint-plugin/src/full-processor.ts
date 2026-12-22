/**
 * Full ESLint Processor for typesugar
 *
 * This processor runs the ACTUAL typesugar macro transformer via the unified
 * TransformationPipeline. It produces properly transformed output with
 * accurate source mappings via PositionMapper.
 *
 * Requirements:
 * - TypeScript must be available
 * - typesugar transformer must be built
 *
 * Trade-offs vs the lightweight processor:
 * - More accurate (real macro expansion)
 * - Better source mapping (offset-based via PositionMapper)
 * - Slower (full TS compilation)
 * - Higher memory usage
 *
 * The text ESLint passes to `preprocess` is what gets transformed — an
 * unsaved editor buffer or stdin input, not whatever is on disk — via a
 * read-file overlay on the pipeline's compiler host.
 *
 * Autofixes are remapped and kept only when they provably edit identical
 * original text (mapping.ts); fixes inside or across macro-expanded code are
 * dropped rather than applied at a wrong offset.
 */

import type { Linter } from "eslint";
import * as path from "node:path";
import * as ts from "typescript";
import { createPipeline, type TransformationPipeline } from "@typesugar/transformer/pipeline";
import { assertSupportedTypeScript } from "@typesugar/transformer";
import {
  LineIndex,
  isTypesugarUnusedImportError,
  mapMessages,
  stripBom,
  type MappingState,
} from "./mapping.js";
import { PLUGIN_VERSION } from "./version.js";

// ---------------------------------------------------------------------------
// Pipeline management
// ---------------------------------------------------------------------------

let pipeline: TransformationPipeline | null = null;

/**
 * Text ESLint handed us that differs from the file on disk (unsaved editor
 * buffers, stdin), keyed by normalized path. The pipeline reads through this
 * overlay, so the BUFFER is linted, not the file on disk.
 */
const bufferOverlay = new Map<string, string>();

function overlayKey(fileName: string): string {
  return path.normalize(path.resolve(fileName));
}

function getPipeline(): TransformationPipeline | null {
  if (!pipeline) {
    try {
      const configPath = ts.findConfigFile(process.cwd(), ts.sys.fileExists, "tsconfig.json");
      if (configPath) {
        pipeline = createPipeline(configPath, {
          verbose: false,
          readFile: (f) => bufferOverlay.get(overlayKey(f)) ?? ts.sys.readFile(f),
          fileExists: (f) => bufferOverlay.has(overlayKey(f)) || ts.sys.fileExists(f),
        });
      }
    } catch (e) {
      console.warn("[typesugar-eslint] Could not create pipeline:", e);
    }
  }
  return pipeline;
}

// ---------------------------------------------------------------------------
// Per-file state for postprocess
// ---------------------------------------------------------------------------

// Removed by postprocess, so a long-lived ESLint process doesn't retain
// every file it has linted.
const fileStates = new Map<string, MappingState & { readonly erased: string }>();

/**
 * Says of the checked text what isn't so of the JavaScript, `state.erased`:
 *
 * - `prefer-const` for a variable that only `q.value = 5` assigns, which is
 *   `q = 5` there;
 * - `no-self-assign` for the `(c = c).value = 5` in which TypeScript reports a
 *   `c` that can't be assigned. The user didn't write that assignment.
 */
function isAboutCheckedTextOnly(
  message: Linter.LintMessage,
  state: MappingState & { readonly erased: string }
): boolean {
  if (message.ruleId !== "prefer-const" && message.ruleId !== "no-self-assign") return false;
  const { transformedSource: checked, erased, originalSource: source } = state;
  if (checked === erased) return false;
  const at = new LineIndex(checked).toOffset(message.line, message.column);
  if (message.ruleId === "prefer-const") {
    const name = /^[\w$\p{ID_Continue}]+/u.exec(checked.slice(at))?.[0];
    return name !== undefined && writesOf(name, erased) > writesOf(name, checked);
  }
  const original = state.toOriginal(at);
  const isAssigned = (text: string, offset: number): boolean =>
    /=\s*$/.test(text.slice(Math.max(0, offset - 200), offset));
  return isAssigned(checked, at) && original !== null && !isAssigned(source, original);
}

/** How often the code assigns the variable `name`: `q = 1`, `q++`, `[q] = xs`. */
function writesOf(name: string, code: string): number {
  const file = ts.createSourceFile("lint.tsx", code, ts.ScriptTarget.Latest, true);
  let count = 0;
  const stack: ts.Node[] = [file];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (ts.isIdentifier(n) && n.text === name && isAssigned(n)) count++;
    ts.forEachChild(n, (c) => void stack.push(c));
  }
  return count;
}

function isAssigned(e: ts.Expression): boolean {
  let child: ts.Node = e;
  for (let p = e.parent; p; child = p, p = p.parent) {
    if (ts.isBinaryExpression(p)) {
      const op = p.operatorToken.kind;
      const assigns = op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment;
      return assigns && p.left === child;
    }
    if (ts.isPrefixUnaryExpression(p) || ts.isPostfixUnaryExpression(p)) {
      return (
        p.operator === ts.SyntaxKind.PlusPlusToken || p.operator === ts.SyntaxKind.MinusMinusToken
      );
    }
    if (ts.isForInStatement(p) || ts.isForOfStatement(p)) return p.initializer === child;
    if (ts.isPropertyAssignment(p) && p.initializer !== child) return false;
    const continues =
      ts.isPropertyAssignment(p) ||
      ts.isShorthandPropertyAssignment(p) ||
      ts.isParenthesizedExpression(p) ||
      ts.isAsExpression(p) ||
      ts.isNonNullExpression(p) ||
      ts.isArrayLiteralExpression(p) ||
      ts.isObjectLiteralExpression(p) ||
      ts.isSpreadElement(p) ||
      ts.isSpreadAssignment(p);
    if (!continues) return false;
  }
  return false;
}

/**
 * Create the full processor that uses the actual typesugar transformer
 */
export function createFullProcessor(): Linter.Processor {
  // PEP-060 item 1: see createProcessor. Memoized.
  assertSupportedTypeScript(ts);
  return {
    meta: {
      name: "typesugar-full",
      version: PLUGIN_VERSION,
    },

    supportsAutofix: true,

    preprocess(text: string, filename: string): Array<string | { text: string; filename: string }> {
      // Process TypeScript files
      const isTypeScript = /\.(ts|tsx)$/.test(filename);
      if (!isTypeScript) {
        return [text];
      }

      const source = stripBom(text);
      const p = getPipeline();
      if (p) {
        try {
          const key = overlayKey(filename);
          const onDisk = ts.sys.readFile(filename);
          const previous = bufferOverlay.has(key) ? bufferOverlay.get(key) : onDisk;
          // Only buffers that differ from disk are kept in the overlay, so a
          // plain `eslint .` run holds no extra copies of the project.
          if (source === onDisk) bufferOverlay.delete(key);
          else bufferOverlay.set(key, source);
          if (previous !== source) {
            // The pipeline's program holds the text it last read for this
            // file; drop it so the text being linted now is what's transformed.
            p.invalidate(filename);
          }
          const result = p.transform(filename);

          if (result.original !== undefined && result.original !== source) {
            // The pipeline transformed something other than the text being
            // linted; linting its output would report on the wrong code.
            console.warn(
              `[typesugar-eslint] ${filename}: transformer did not see the buffer being linted; linting it untransformed`
            );
            return [text];
          }

          // The text that is type-checked: calls and member reads the
          // JavaScript doesn't have are there as written.
          const { code, mapper } = result.checked ?? result;
          fileStates.set(filename, {
            originalSource: source,
            transformedSource: code,
            toOriginal: (offset) => mapper.toOriginal(offset),
            erased: result.code,
          });

          return [code];
        } catch (e) {
          console.warn(`[typesugar-eslint] Transform failed for ${filename}:`, e);
        }
      }

      // Fallback: return original
      return [text];
    },

    postprocess(messages: Linter.LintMessage[][], filename: string): Linter.LintMessage[] {
      const state = fileStates.get(filename);
      fileStates.delete(filename);
      if (!state) {
        return messages.flat();
      }

      const own = messages.flat().filter((message) => !isAboutCheckedTextOnly(message, state));
      return mapMessages(own, state).filter(
        (message) => !isTypesugarUnusedImportError(message, state.originalSource)
      );
    },
  };
}

/**
 * Clear the transform cache (delegates to pipeline.invalidateAll())
 */
export function clearTransformCache(): void {
  fileStates.clear();
  bufferOverlay.clear();
  if (pipeline) {
    pipeline.invalidateAll();
  }
}
