/**
 * @typesugar/contracts — Design by Contract for TypeScript
 *
 * Provides compile-time and runtime contract checking:
 *
 * - `requires(condition, message?)` — Precondition (inline)
 * - `ensures(condition, message?)` — Postcondition (inline)
 * - `old(expr)` — Capture pre-call value (inside ensures)
 * - `forall(xs, predicate)`, `exists(xs, predicate)` — Conditions about the elements of an
 *   array, or the integers in a `range(from, to)`
 * - `@contract` — a retired form (TS9232): requires:/ensures:/assert: labeled blocks work without it
 * - `@invariant(predicate, message?)` — Class invariant
 * - `comptime(() => expr)` — Compile-time constant evaluation
 *
 * Contracts are strippable in production via configuration:
 * - `contracts.mode: "full"` — All checks (default)
 * - `contracts.mode: "assertions"` — Only invariants
 * - `contracts.mode: "none"` — All stripped
 *
 * ## Proof Engine
 *
 * The proof engine attempts to verify conditions at compile time:
 * 1. **Constant evaluation** — Static values (`true`, `5 > 3`, `comptime()` results)
 * 2. **Type deduction** — From Refined<T, Brand> types (e.g., Positive implies > 0)
 * 3. **Algebraic rules** — Mathematical identities and transitivity
 * 4. **Linear arithmetic** — Fourier-Motzkin elimination for linear constraints
 *
 * ## Compile-Time Evaluation with comptime()
 *
 * The `comptime()` macro evaluates expressions at build time and replaces
 * them with their computed values. This integrates with the prover's
 * constant evaluation layer:
 *
 * ```typescript
 * import { requires, comptime } from "@typesugar/contracts";
 *
 * // Compile-time constants are automatically proven
 * const BUFFER_SIZE = comptime(() => 1024 * 16);  // Becomes: 16384
 * const MAX_RETRIES = comptime(() => Math.min(10, 3 + 2));  // Becomes: 5
 *
 * function allocateBuffer(size: number) {
 *   // Prover can statically verify this when size is BUFFER_SIZE
 *   requires(size > 0 && size <= BUFFER_SIZE);
 *   return new ArrayBuffer(size);
 * }
 * ```
 *
 * @example Basic contracts
 * ```typescript
 * import "@typesugar/contracts/syntax";
 * import { requires, ensures, old, invariant } from "@typesugar/contracts";
 *
 * // Inline style
 * function withdraw(account: Account, amount: Positive): number {
 *   requires(account.balance >= amount, "Insufficient funds");
 *   ensures(account.balance >= 0);
 *   account.balance -= amount;
 *   return account.balance;
 * }
 *
 * // Block style
 * function deposit(account: Account, amount: Positive): void {
 *   requires: { amount > 0; }
 *   ensures: { account.balance === old(account.balance) + amount; }
 *   account.balance += amount;
 * }
 *
 * // Class invariant
 * @invariant((self) => self.balance >= 0)
 * class BankAccount {
 *   balance = 0;
 *   withdraw(amount: Positive): void { this.balance -= amount; }
 * }
 * ```
 *
 * @example Compile-time evaluation
 * ```typescript
 * import { requires, comptime } from "@typesugar/contracts";
 *
 * // Complex computation done at build time
 * const PRIMES = comptime(() => {
 *   const sieve = (n: number) => {
 *     const isPrime = Array(n + 1).fill(true);
 *     isPrime[0] = isPrime[1] = false;
 *     for (let i = 2; i * i <= n; i++) {
 *       if (isPrime[i]) for (let j = i * i; j <= n; j += i) isPrime[j] = false;
 *     }
 *     return isPrime.map((p, i) => p ? i : -1).filter(x => x > 0);
 *   };
 *   return sieve(100);
 * });
 * // PRIMES becomes: [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, ...]
 *
 * function isPrime(n: number): boolean {
 *   requires(n > 0);
 *   return PRIMES.includes(n);
 * }
 * ```
 */

// =============================================================================
// PEP-050 (Case-1): This `.` entry is the **runtime** API and does NOT import
// `typescript`. The macro definitions + compile-time proof/parsing helpers
// (which import `typescript`) live in the isolated `./macros` entry, loaded by
// the transformer at build time. See ./macros.ts and docs/guides/authoring-libraries.md.
// =============================================================================

// --- Compile-Time Evaluation ---
// Re-export comptime for convenient use with contracts.
// comptime() evaluates expressions at build time and integrates with
// the prover's constant evaluation layer.
// Note: comptime is available from @typesugar/macros or the umbrella typesugar package
// Users should import it directly from one of those packages

// --- Runtime API ---
export { requires, ensures, old, captureOld, decidable, laws } from "./runtime/api.js";
export { forall, exists, range, type Range } from "./runtime/quantifiers.js";
// Runtime stubs for the @invariant / @contract attribute macros (the import
// survives macro expansion, so the names must exist at runtime).
export { invariant, contract } from "./runtime/decorators.js";

// --- Configuration ---
export {
  type ContractConfig,
  type DecidabilityWarningLevel,
  type DecidabilityFallbackInfo,
  setContractConfig,
  getContractConfig,
  registerProverPlugin,
  shouldEmitCheck,
  // Decidability warning helpers
  emitDecidabilityWarning,
  canProveAtCompileTime,
  mustCheckAtRuntime,
} from "./config.js";

// --- Prover ---
// Note: the compile-time proof engine (tryProve, tryProveAsync,
// proveGoalWithPlugins, tryProveWithCertificate[Async], extractTypeFacts) imports
// `typescript` and is therefore exposed from "@typesugar/contracts/macros" only.
export type { ProofResult, ProverPlugin } from "./prover/index.js";
export type { TypeFact } from "./prover/type-facts.js";
export {
  // Proof certificates (Coq-inspired)
  type ProofCertificate,
  type ProofStep,
  type ProofMethod,
  createCertificate,
  succeedCertificate,
  failCertificate,
  addStep,
  createStep,
  formatCertificate,
  certificateToResult,
} from "./prover/certificate.js";
// Refinement facts are JSDoc tags on the refined type's declaration
// (`@refinement`, `@widens`, `@decidable`), read per program by the prover
// in "@typesugar/contracts/macros"; there is nothing to register.
export type { Decidability, ProofStrategy } from "./prover/type-facts.js";
export {
  tryAlgebraicProof,
  registerAlgebraicRule,
  getAllAlgebraicRules,
  type AlgebraicRule,
  type AlgebraicProofResult,
} from "./prover/algebra.js";
export {
  tryLinearArithmetic,
  tryLinearProof,
  trySimpleLinearProof,
  type LinearProofResult,
} from "./prover/linear.js";

// --- Parser ---
// The parser/predicate and parser/contract-block modules import `typescript`
// (they walk the TS AST), so their values are exposed from
// "@typesugar/contracts/macros". Only the runtime-pure types stay here.
export type { ContractCondition } from "./parser/predicate.js";
export type { ParsedContractBlocks, EnsuresBlock } from "./parser/contract-block.js";

// --- Runtime Errors ---
export {
  ContractError,
  PreconditionError,
  PostconditionError,
  AssertionError,
  InvariantError,
} from "./runtime/errors.js";

// --- old() utilities ---
// extractOldCaptures / generateOldCaptureStatements import `typescript`; they are
// exposed from "@typesugar/contracts/macros". The OldCapture type stays here.
export type { OldCapture } from "./macros/old.js";

// --- Laws Verification System ---
// Re-export law types and verification utilities (runtime-pure). The @laws macro
// (`lawsAttribute`) imports `typescript` and is exposed from "@typesugar/contracts/macros".
export {
  // Core types
  type Law,
  type LawSet,
  type LawGenerator,
  type ProofHint,
  type Arbitrary,
  // Verification types
  type VerificationMode,
  type UndecidableAction,
  type VerifyOptions,
  type LawVerificationResult,
  type VerificationSummary,
  type LawsDecoratorOptions,
  type LawsOptions,
  type LawsCallOptions,
  // Builder utilities
  defineLaw,
  combineLaws,
  filterLaws,
  filterByHint,
} from "./laws/types.js";
export {
  // Configuration
  type LawsConfig,
  setLawsConfig,
  getLawsConfig,
  resetLawsConfig,
  // Verification functions
  verifyLaw,
  verifyLaws,
  verifyLawsAsync,
  // Utilities
  proofHintToFacts,
  generatePropertyTest,
  formatVerificationSummary,
} from "./laws/verify.js";
