/**
 * Generic Law Verification System
 *
 * This module provides infrastructure for defining and verifying algebraic
 * laws for any interface or abstraction. It serves as the foundation for
 * domain-specific law checking like @typesugar/fp typeclass laws.
 *
 * ## Quick Start
 *
 * ```typescript
 * import { defineLaw, laws } from "@typesugar/contracts";
 *
 * // 1. Define an interface
 * interface Stack<T> {
 *   push(item: T): void;
 *   pop(): T | undefined;
 *   peek(): T | undefined;
 * }
 *
 * // 2. Define laws for the interface
 * function stackLaws<T>(stack: Stack<T>, eq: Eq<T>) {
 *   return [
 *     defineLaw({
 *       name: "pop-after-push",
 *       arity: 1,
 *       description: "pop() returns the most recently pushed item",
 *       check: (item: T) => {
 *         stack.push(item);
 *         return eq.equals(stack.pop()!, item);
 *       },
 *     }),
 *   ];
 * }
 *
 * // 3. Test the laws of an implementation, in a test file
 * const myStack: Stack<string> = new ArrayStack();
 * laws(myStack, stackLaws, { eq: eqString, arbitrary: arbString });
 * ```
 *
 * @module
 */

// ============================================================================
// Type Definitions
// ============================================================================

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
  // Builder utilities
  defineLaw,
  combineLaws,
  filterLaws,
  filterByHint,
} from "./types.js";

// ============================================================================
// Verification Engine
// ============================================================================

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
} from "./verify.js";

export { laws } from "../runtime/api.js";
