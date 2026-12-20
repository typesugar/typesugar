/**
 * Tests for Coq-inspired improvements to @typesugar/contracts
 *
 * - Linear arithmetic solver (Fourier-Motzkin)
 * - Decidability warnings
 * - Vec<T, N> length-indexed arrays
 * - Proof certificates
 *
 * Refinement facts, widening and decidability read from refined type
 * declarations are tested in refinement-facts.test.ts.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { TypeFact } from "@typesugar/contracts";

// ============================================================================
// Linear Arithmetic Solver Tests
// ============================================================================

describe("linear arithmetic solver", () => {
  it("should prove simple linear inequalities", async () => {
    const { tryLinearArithmetic } = await import("@typesugar/contracts");

    const facts: TypeFact[] = [
      { variable: "x", predicate: "x > 0" },
      { variable: "y", predicate: "y > 0" },
    ];

    // Sum of positives is positive
    const result = tryLinearArithmetic("x + y > 0", facts);
    expect(result.proven).toBe(true);
    expect(result.method).toBe("linear");
  });

  it("should prove transitivity", async () => {
    const { tryLinearArithmetic } = await import("@typesugar/contracts");

    const facts: TypeFact[] = [
      { variable: "x", predicate: "x > y" },
      { variable: "y", predicate: "y > z" },
    ];

    // x > y && y > z implies x > z
    const result = tryLinearArithmetic("x > z", facts);
    expect(result.proven).toBe(true);
  });

  it("should prove positive implies non-negative", async () => {
    const { trySimpleLinearProof } = await import("@typesugar/contracts");

    const facts: TypeFact[] = [{ variable: "x", predicate: "x > 0" }];

    const result = trySimpleLinearProof("x >= 0", facts);
    expect(result.proven).toBe(true);
  });

  it("should prove constant bounds", async () => {
    const { tryLinearArithmetic } = await import("@typesugar/contracts");

    const facts: TypeFact[] = [
      { variable: "x", predicate: "x >= 5" },
      { variable: "y", predicate: "y >= 3" },
    ];

    const result = tryLinearArithmetic("x + y >= 8", facts);
    expect(result.proven).toBe(true);
  });

  it("should not prove false goals", async () => {
    const { tryLinearArithmetic } = await import("@typesugar/contracts");

    const facts: TypeFact[] = [{ variable: "x", predicate: "x > 0" }];

    // Cannot prove x < 0 when x > 0
    const result = tryLinearArithmetic("x < 0", facts);
    expect(result.proven).toBe(false);
  });

  it("should handle equality constraints", async () => {
    const { tryLinearArithmetic } = await import("@typesugar/contracts");

    const facts: TypeFact[] = [{ variable: "x", predicate: "x === 5" }];

    const result = tryLinearArithmetic("x >= 5", facts);
    expect(result.proven).toBe(true);
  });

  it("should prove difference constraints", async () => {
    const { tryLinearArithmetic } = await import("@typesugar/contracts");

    // Test transitivity: x > y and y > 0 implies x > 0
    const facts: TypeFact[] = [
      { variable: "x", predicate: "x > y" },
      { variable: "y", predicate: "y > 0" },
    ];

    const result = tryLinearArithmetic("x > 0", facts);
    expect(result.proven).toBe(true);
  });
});

// ============================================================================
// Decidability Annotations Tests
// ============================================================================

describe("decidability annotations", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("should emit decidability warnings", async () => {
    const { emitDecidabilityWarning, setContractConfig, getContractConfig } =
      await import("@typesugar/contracts");

    // Configure to warn on fallback
    setContractConfig({
      ...getContractConfig(),
      decidabilityWarnings: {
        warnOnFallback: "warn",
        warnOnSMT: "info",
        ignoreBrands: [],
      },
    });

    emitDecidabilityWarning({
      brand: "TestPredicate",
      expectedStrategy: "compile-time",
      actualStrategy: "runtime",
      reason: "Could not evaluate at compile time",
    });

    expect(console.warn).toHaveBeenCalled();
  });

  it("should respect ignored brands in warnings", async () => {
    const { emitDecidabilityWarning, setContractConfig, getContractConfig } =
      await import("@typesugar/contracts");

    setContractConfig({
      ...getContractConfig(),
      decidabilityWarnings: {
        warnOnFallback: "warn",
        warnOnSMT: "info",
        ignoreBrands: ["IgnoredBrand"],
      },
    });

    emitDecidabilityWarning({
      brand: "IgnoredBrand",
      expectedStrategy: "compile-time",
      actualStrategy: "runtime",
    });

    expect(console.warn).not.toHaveBeenCalled();
  });
});

// ============================================================================
// Vec<T, N> Length-Indexed Array Tests
// ============================================================================

describe("Vec<T, N> length-indexed arrays", () => {
  it("should create empty Vec", async () => {
    const { Vec } = await import("@typesugar/type-system");

    const empty = Vec.empty<string>();
    expect(empty.length).toBe(0);
    expect(Vec.toArray(empty)).toEqual([]);
  });

  it("should create singleton Vec", async () => {
    const { Vec } = await import("@typesugar/type-system");

    const single = Vec.singleton("hello");
    expect(single.length).toBe(1);
    expect(Vec.toArray(single)).toEqual(["hello"]);
  });

  it("should create Vec from array", async () => {
    const { Vec } = await import("@typesugar/type-system");

    const v = Vec.from<number, 3>([1, 2, 3]);
    expect(v.length).toBe(3);
    expect(Vec.toArray(v)).toEqual([1, 2, 3]);
  });

  it("should create Vec from tuple", async () => {
    const { Vec } = await import("@typesugar/type-system");

    const v = Vec.tuple("a", "b", "c");
    expect(v.length).toBe(3);
    expect(Vec.toArray(v)).toEqual(["a", "b", "c"]);
  });

  it("should create filled Vec", async () => {
    const { Vec } = await import("@typesugar/type-system");

    const v = Vec.fill(0, 5);
    expect(v.length).toBe(5);
    expect(Vec.toArray(v)).toEqual([0, 0, 0, 0, 0]);
  });

  it("should create generated Vec", async () => {
    const { Vec } = await import("@typesugar/type-system");

    const v = Vec.generate(4, (i) => i * 2);
    expect(v.length).toBe(4);
    expect(Vec.toArray(v)).toEqual([0, 2, 4, 6]);
  });

  it("should cons (prepend) element", async () => {
    const { Vec } = await import("@typesugar/type-system");

    const v3 = Vec.from<number, 3>([1, 2, 3]);
    const v4 = Vec.cons(0, v3);
    expect(v4.length).toBe(4);
    expect(Vec.toArray(v4)).toEqual([0, 1, 2, 3]);
  });

  it("should snoc (append) element", async () => {
    const { Vec } = await import("@typesugar/type-system");

    const v3 = Vec.from<number, 3>([1, 2, 3]);
    const v4 = Vec.snoc(v3, 4);
    expect(v4.length).toBe(4);
    expect(Vec.toArray(v4)).toEqual([1, 2, 3, 4]);
  });

  it("should append two Vecs", async () => {
    const { Vec } = await import("@typesugar/type-system");

    const a = Vec.from<number, 2>([1, 2]);
    const b = Vec.from<number, 3>([3, 4, 5]);
    const c = Vec.append(a, b);
    expect(c.length).toBe(5);
    expect(Vec.toArray(c)).toEqual([1, 2, 3, 4, 5]);
  });

  it("should get head", async () => {
    const { Vec } = await import("@typesugar/type-system");

    const v = Vec.from<number, 3>([1, 2, 3]);
    expect(Vec.head(v)).toBe(1);
  });

  it("should get tail", async () => {
    const { Vec } = await import("@typesugar/type-system");

    const v = Vec.from<number, 3>([1, 2, 3]);
    const t = Vec.tail(v);
    expect(t.length).toBe(2);
    expect(Vec.toArray(t)).toEqual([2, 3]);
  });

  it("should get last", async () => {
    const { Vec } = await import("@typesugar/type-system");

    const v = Vec.from<number, 3>([1, 2, 3]);
    expect(Vec.last(v)).toBe(3);
  });

  it("should get init", async () => {
    const { Vec } = await import("@typesugar/type-system");

    const v = Vec.from<number, 3>([1, 2, 3]);
    const i = Vec.init(v);
    expect(i.length).toBe(2);
    expect(Vec.toArray(i)).toEqual([1, 2]);
  });

  it("should take elements", async () => {
    const { Vec } = await import("@typesugar/type-system");

    const v = Vec.from<number, 5>([1, 2, 3, 4, 5]);
    const taken = Vec.take(v, 3);
    expect(taken.length).toBe(3);
    expect(Vec.toArray(taken)).toEqual([1, 2, 3]);
  });

  it("should drop elements", async () => {
    const { Vec } = await import("@typesugar/type-system");

    const v = Vec.from<number, 5>([1, 2, 3, 4, 5]);
    const dropped = Vec.drop(v, 2);
    expect(dropped.length).toBe(3);
    expect(Vec.toArray(dropped)).toEqual([3, 4, 5]);
  });

  it("should get element at index", async () => {
    const { Vec } = await import("@typesugar/type-system");

    const v = Vec.from<number, 3>([10, 20, 30]);
    expect(Vec.get(v, 0)).toBe(10);
    expect(Vec.get(v, 1)).toBe(20);
    expect(Vec.get(v, 2)).toBe(30);
  });

  it("should throw on out-of-bounds access", async () => {
    const { Vec } = await import("@typesugar/type-system");

    const v = Vec.from<number, 3>([1, 2, 3]);
    expect(() => Vec.get(v, 5)).toThrow("index out of bounds");
    expect(() => Vec.get(v, -1)).toThrow("index out of bounds");
  });

  it("should map over Vec", async () => {
    const { Vec } = await import("@typesugar/type-system");

    const v = Vec.from<number, 3>([1, 2, 3]);
    const doubled = Vec.map(v, (x) => x * 2);
    expect(doubled.length).toBe(3);
    expect(Vec.toArray(doubled)).toEqual([2, 4, 6]);
  });

  it("should zip two Vecs", async () => {
    const { Vec } = await import("@typesugar/type-system");

    const a = Vec.from<number, 3>([1, 2, 3]);
    const b = Vec.from<string, 3>(["a", "b", "c"]);
    const zipped = Vec.zip(a, b);
    expect(zipped.length).toBe(3);
    expect(Vec.toArray(zipped)).toEqual([
      [1, "a"],
      [2, "b"],
      [3, "c"],
    ]);
  });

  it("should reverse Vec", async () => {
    const { Vec } = await import("@typesugar/type-system");

    const v = Vec.from<number, 3>([1, 2, 3]);
    const r = Vec.reverse(v);
    expect(r.length).toBe(3);
    expect(Vec.toArray(r)).toEqual([3, 2, 1]);
  });

  it("should check isVec", async () => {
    const { Vec, isVec } = await import("@typesugar/type-system");

    const v = Vec.from<number, 3>([1, 2, 3]);
    const arr = [1, 2, 3];

    expect(isVec(v)).toBe(true);
    expect(isVec(arr)).toBe(false);
    expect(isVec(null)).toBe(false);
    expect(isVec(undefined)).toBe(false);
  });

  it("should throw on length mismatch in from()", async () => {
    const { Vec } = await import("@typesugar/type-system");

    // This would be a type error in strict mode, but at runtime:
    // Vec.from validates length matches
    expect(() => {
      const arr = [1, 2];
      const v = Vec.from<number, 5>(arr);
      // Force access to trigger check if lazy
      Vec.get(v, 4);
    }).toThrow();
  });
});

// ============================================================================
// Proof Certificates Tests
// ============================================================================

describe("proof certificates", () => {
  it("should create a proof certificate", async () => {
    const { createCertificate, succeedCertificate, createStep } =
      await import("@typesugar/contracts");

    // createCertificate takes (goal, assumptions)
    let cert = createCertificate("x > 0", []);
    expect(cert.goal).toBe("x > 0");
    expect(cert.proven).toBe(false);

    const step = createStep("identity", "Goal matches known fact");
    // succeedCertificate adds the step AND marks as proven
    cert = succeedCertificate(cert, "type", step);
    expect(cert.proven).toBe(true);
    expect(cert.method).toBe("type");
    // succeedCertificate adds the step, so we expect 1 step
    expect(cert.steps.length).toBe(1);
  });

  it("should create a failed certificate", async () => {
    const { createCertificate, failCertificate } = await import("@typesugar/contracts");

    let cert = createCertificate("impossible > 0", []);
    cert = failCertificate(cert, "No proof found");

    expect(cert.proven).toBe(false);
    expect(cert.failureReason).toBe("No proof found");
  });

  it("should format certificate as string", async () => {
    const { createCertificate, succeedCertificate, formatCertificate, createStep } =
      await import("@typesugar/contracts");

    let cert = createCertificate("x > 0", []);
    const step = createStep("constant", "Evaluated at compile time");
    cert = succeedCertificate(cert, "constant", step);

    const formatted = formatCertificate(cert);
    expect(formatted).toContain("x > 0");
    expect(formatted).toContain("PROVEN");
    expect(formatted).toContain("constant");
  });

  it("summary never prints 'undefined' when a step has no justification (docs A#20)", async () => {
    const { createCertificate, succeedCertificate, formatCertificate } =
      await import("@typesugar/contracts");
    const facts: TypeFact[] = [{ variable: "x", predicate: "x > 0" }];
    // The contracts guide's example: a step literal with rule + description only.
    const cert = succeedCertificate(createCertificate("x >= 0", facts), "linear", {
      rule: "positive_implies_nonneg",
      description: "x > 0 implies x >= 0",
    } as any);
    const out = formatCertificate(cert);
    expect(out).not.toContain("undefined");
    expect(out).toContain("Summary: Proven by linear: x > 0 implies x >= 0");

    const bare = succeedCertificate(createCertificate("y > 0", []), "type", {
      rule: "r",
    } as any);
    expect(formatCertificate(bare)).toMatch(/^Summary: Proven by type$/m);
    expect(formatCertificate(bare)).not.toContain("undefined");
  });

  it("should convert certificate to proof result", async () => {
    const { createCertificate, succeedCertificate, certificateToResult, createStep } =
      await import("@typesugar/contracts");

    let cert = createCertificate("test", []);
    const step = createStep("algebra", "Sum of positives");
    cert = succeedCertificate(cert, "algebra", step);

    const result = certificateToResult(cert);
    expect(result.proven).toBe(true);
    expect(result.method).toBe("algebra");
  });

  it("should build a certificate with steps manually", async () => {
    const { createCertificate, succeedCertificate, createStep, addStep } =
      await import("@typesugar/contracts");

    // Start with facts and a goal
    const facts: TypeFact[] = [{ variable: "x", predicate: "x > 0" }];
    let cert = createCertificate("x > 0", facts);

    expect(cert.proven).toBe(false);
    expect(cert.goal).toBe("x > 0");
    expect(cert.assumptions).toEqual(facts);

    // Manually add steps to demonstrate the certificate building process
    // Step 1: Note that the goal matches a known assumption
    const identityStep = createStep("identity", "Goal 'x > 0' matches assumption");
    cert = addStep(cert, identityStep);
    expect(cert.steps.length).toBe(1);

    // Step 2: Mark as proven with the proof method
    const finalStep = createStep("deduction", "Verified against type facts");
    cert = succeedCertificate(cert, "type", finalStep);

    expect(cert.proven).toBe(true);
    expect(cert.method).toBe("type");
    expect(cert.steps.length).toBe(2); // addStep + succeedCertificate
  });
});

// ============================================================================
// @decidable Macro Tests
// ============================================================================

describe("@decidable macro", () => {
  it("exports a runtime stub that registers nothing", async () => {
    const { decidable } = await import("@typesugar/contracts");

    expect(typeof decidable).toBe("function");
    // The decidability is read from the type alias's declaration at build
    // time; at runtime the decorator is an identity.
    const target = { a: 1 };
    expect(decidable("compile-time", "constant")(target)).toBe(target);
  });

  it("should export decidableAttribute", async () => {
    const { decidableAttribute } = await import("@typesugar/contracts/macros");

    expect(decidableAttribute).toBeDefined();
    expect(decidableAttribute.name).toBe("decidable");
    expect(decidableAttribute.validTargets).toEqual(["type"]);
  });
});

// ============================================================================
// Check Elision Tests
// ============================================================================

describe("check elision with decidability", () => {
  it("should prove goals matching type facts", async () => {
    const { tryLinearArithmetic } = await import("@typesugar/contracts");

    // Numeric goals are proven by the linear engine, not algebraic rules.
    const facts: TypeFact[] = [{ variable: "x", predicate: "x > 0" }];
    const result = tryLinearArithmetic("x > 0", facts);

    expect(result.proven).toBe(true);
    expect(result.method).toBe("linear");
  });

  it("should use linear solver for numerical bounds", async () => {
    const { tryLinearArithmetic, trySimpleLinearProof } = await import("@typesugar/contracts");

    // Test simple linear proof: x > 0 implies x >= 0
    const result = trySimpleLinearProof("x >= 0", [{ variable: "x", predicate: "x > 0" }]);

    expect(result.proven).toBe(true);
    expect(result.method).toBe("linear");
  });

  it("classifies decidability levels", async () => {
    const { canProveAtCompileTime, mustCheckAtRuntime } = await import("@typesugar/contracts");

    expect(canProveAtCompileTime("compile-time")).toBe(true);
    expect(canProveAtCompileTime("runtime")).toBe(false);
    expect(mustCheckAtRuntime("compile-time")).toBe(false);
    expect(mustCheckAtRuntime("runtime")).toBe(true);
  });

  it("should elide checks when proof succeeds for compound expressions", async () => {
    const { tryAlgebraicProof, trySimpleLinearProof } = await import("@typesugar/contracts");

    // Compound facts from multiple type facts
    const facts: TypeFact[] = [
      { variable: "x", predicate: "x > 0" },
      { variable: "y", predicate: "y >= 0" },
    ];

    // x + y >= 0 should be provable (x > 0, y >= 0 => x + y > 0 >= 0)
    const result = trySimpleLinearProof("x + y >= 0", facts);
    expect(result.proven).toBe(true);

    // But x + y > 5 cannot be proven without knowing specific values
    const unprovable = tryAlgebraicProof("x + y > 5", facts);
    expect(unprovable.proven).toBe(false);
  });
});
