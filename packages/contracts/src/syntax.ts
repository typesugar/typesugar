/**
 * The contract-block labels (PEP-066 §6): `requires:` / `ensures:` / `assert:`
 * blocks, which implicitly apply `@contract`. Import them with the module (all its
 * labels, under their own names) or by name, under a name of the file's
 * choosing (`import { requires as pre } from "@typesugar/contracts/syntax"`):
 *
 * ```ts
 * import "@typesugar/contracts/syntax";
 * ```
 *
 * Without this import the labels are left as ordinary JavaScript labeled
 * statements (dead code) and the transformer warns (TS9224). The marker is
 * carried by the `@syntax-labels` JSDoc tag on the exported constant (a real
 * declaration, so it survives `.d.ts` generation).
 *
 * @syntax-labels contract
 */
export const __typesugar_syntax_labels_contract = true;

/**
 * `requires: { ... }`: preconditions (the contract macro). The value only
 * names the label for imports; the transformer consumes the label and
 * removes its import from the output.
 */
export const requires: { readonly __typesugarLabel: "requires" } = Object.freeze({
  __typesugarLabel: "requires",
});
/** `ensures: { ... }` / `ensures: (result) => { ... }`: postconditions (the contract macro). */
export const ensures: { readonly __typesugarLabel: "ensures" } = Object.freeze({
  __typesugarLabel: "ensures",
});
/**
 * `assert: { ... }`: conditions that hold at that point of the function body
 * (the contract macro), in any block of it.
 */
export const assert: { readonly __typesugarLabel: "assert" } = Object.freeze({
  __typesugarLabel: "assert",
});
