/**
 * Activation marker (PEP-052) — import this module to activate do-notation
 * LABEL syntax (`seq:`/`par:`) in the importing file AND bring
 * the instances for `Effect`, `Option`, `Either`, `Stream` and `STM` into scope for it:
 *
 * ```ts
 * import "@typesugar/effect/syntax/do";
 * ```
 *
 * One import covers both halves of the gate: the re-exported labels (`let`,
 * `seq`, `par`, `all`) are std's, followed to their declaration (PEP-066 §6;
 * the `@syntax-labels` tags below mark this file as a syntax module, whose
 * exports a side-effect import brings in), and the re-exported instances satisfy
 * the scope-based instance resolution (Wave 3). The std builtin instances
 * (Array/Promise/Iterable/AsyncIterable) are re-exported too, so mixed
 * Effect + Promise files need only this one marker.
 *
 * @syntax-labels letYield
 * @syntax-labels parYield
 */
export const __typesugar_syntax_labels_effect_do = true;

export {
  flatMapEffect,
  parCombineEffect,
  flatMapEffectOption,
  flatMapEffectEither,
  flatMapEffectStream,
  flatMapEffectSTM,
  // From the entry, so that the build puts all the package's declarations in one
  // file: an `@impl` tag names a type (`ChunkF`) that has to be in the same one.
} from "../index.js";
// std's do-notation labels, so `import { seq as doSeq } from
// "@typesugar/effect/syntax/do"` is the same label as std's (PEP-066 §6:
// a label is identified by the export it resolves to, re-exports followed).
export { let, seq, par, all } from "@typesugar/std/syntax/do";
export {
  flatMapArray,
  flatMapPromise,
  flatMapIterable,
  flatMapAsyncIterable,
  parCombinePromise,
  parCombineArray,
  parCombineIterable,
  parCombineAsyncIterable,
} from "@typesugar/std/syntax/do";
