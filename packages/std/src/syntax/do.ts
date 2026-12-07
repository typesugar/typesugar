/**
 * The do-notation labels (PEP-066 §6): `let:`/`seq:` comprehensions (with
 * `yield:`/`pure:`/`return:` continuations) and the parallel `par:`/`all:`
 * form (with `yield:`/`pure:` continuations). A file brings them into scope
 * by importing them: all at once, under their own names,
 *
 * ```ts
 * import "@typesugar/std/syntax/do";
 * ```
 *
 * or one by name, under a name of the file's choosing:
 *
 * ```ts
 * import { let as doLet } from "@typesugar/std/syntax/do";
 * doLet: { x << fetchX(); } yield: { x }
 * ```
 *
 * Without an import the labels are left as ordinary JavaScript labeled
 * statements and the transformer warns (TS9224). The continuations
 * (`yield:`, ...) are part of the main label and are not imported. The
 * `@syntax-labels` JSDoc tags below mark this as a syntax module, which is
 * what lets a side-effect import bring in all its labels.
 *
 * @syntax-labels letYield
 * @syntax-labels parYield
 */
export const __typesugar_syntax_labels_do = true;

/**
 * A label (PEP-066 §6): the value only names the label for imports; the
 * transformer consumes the label and removes its import from the output.
 */
export type SyntaxLabel<Name extends string> = { readonly __typesugarLabel: Name };

const label = <Name extends string>(name: Name): SyntaxLabel<Name> =>
  Object.freeze({ __typesugarLabel: name });

// `let` is a reserved word in a module, so it is exported under that name
// from a local binding (`import { let as doLet }` is how a file renames it).
const letLabel = label("let");
/** `let: { x << fx; } yield: { ... }`: a sequential comprehension (the letYield macro). */
export { letLabel as let };
/** `seq:`: the same as `let:` (the letYield macro). */
export const seq = label("seq");
/** `par: { a << fa; b << fb; } yield: { ... }`: a parallel comprehension (the parYield macro). */
export const par = label("par");
/** `all:`: the same as `par:` (the parYield macro). */
export const all = label("all");

// PEP-052 Wave 3: this marker doubles as the INSTANCE PROVIDER for the std
// builtins. Do-notation instance lookup is scope-based (an instance must be
// exported by some module the file imports); since every do-notation file
// already imports this module for the labels, re-exporting the builtin
// instances here means the common case needs zero additional imports. The
// re-exported modules are the runtime-only twins — no `typescript` in the
// user's bundle.
export {
  flatMapArray,
  flatMapPromise,
  flatMapIterable,
  flatMapAsyncIterable,
} from "../typeclasses/flatmap-instances.js";
export {
  parCombinePromise,
  parCombineArray,
  parCombineIterable,
  parCombineAsyncIterable,
} from "../typeclasses/par-combine-instances.js";
