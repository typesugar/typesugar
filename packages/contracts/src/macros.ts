/**
 * @typesugar/contracts — Macro definitions (BUILD-TIME ONLY).
 *
 * This entry imports `typescript` and is loaded by the transformer at build time
 * (via the `./macros` subpath). It must NOT be imported by application runtime
 * code — the runtime stubs + helpers live in the package's `.` entry. See PEP-050.
 *
 * Importing this module registers all of the contract macros with the global
 * registry (each macro module self-registers as a side effect of import):
 *   - requires(), ensures(), old() expression macros
 *   - @contract, @invariant, @decidable, @laws attribute macros
 *
 * It also re-exports the compile-time helpers (parser, prover engine, type-fact
 * extraction) that operate on the TypeScript AST.
 */

import { config, type ContractsConfig } from "@typesugar/core";
import { setContractsConfigSource } from "./config.js";

// --- Unified config ---
// The runtime entry can't import @typesugar/core (PEP-050), so the build-time
// entry wires `contracts.*` from the unified config into getContractConfig().
setContractsConfigSource({
  get: () => config.get<ContractsConfig & Record<string, unknown>>("contracts"),
  set: (values) => config.set(values),
});

// --- Macro definitions (importing each module runs its globalRegistry.register) ---
export { requiresMacro } from "./macros/requires.js";
export { ensuresMacro } from "./macros/ensures.js";
export { oldMacro } from "./macros/old.js";
export { contractAttribute } from "./macros/contract.js";
export { invariantAttribute } from "./macros/invariant.js";
export { decidableAttribute } from "./macros/decidable.js";
export { lawsAttribute, lawsMacro, type LawsDecoratorOptions } from "./macros/laws.js";

// --- Checks on the ways to make a refined value, whose types the prover trusts ---
import "@typesugar/type-system/macros"; // casts, `any` and unsafeRefine
import "./macros/widen-check.js";

// --- Calls that break a `requires` ---
import "./macros/call-check.js";

// --- old() capture helpers (operate on the TS AST) ---
export { type OldCapture, extractOldCaptures, generateOldCaptureStatements } from "./macros/old.js";

// --- Parser (TS AST → normalized predicates / contract blocks) ---
export {
  type ContractCondition,
  normalizeExpression,
  extractConditionsFromBlock,
} from "./parser/predicate.js";
export {
  type ParsedContractBlocks,
  type EnsuresBlock,
  parseContractBlocks,
} from "./parser/contract-block.js";

// --- Prover engine (compile-time proof attempts; require MacroContext / TS AST) ---
export {
  type ProofResult,
  type ProverPlugin,
  tryProve,
  tryProveAsync,
  proveGoalWithPlugins,
  tryProveWithCertificate,
  tryProveWithCertificateAsync,
} from "./prover/index.js";

// --- Type-fact extraction (walks the TS type checker) ---
export { extractTypeFacts } from "./prover/extract.js";

// --- Refinement facts, read from refined type declarations per program ---
export {
  type RefinementDeclaration,
  type RefinementUse,
  getRefinementDeclaration,
  resolveRefinement,
  refinementFacts,
  canWidenRefinement,
} from "./prover/refinement-index.js";
