/**
 * What typesugar takes the result of an extension call to be, for signatures made of every kind of
 * type node, by what TypeScript says of the plain call: `recv.f(x).clone()` must not call the
 * extension `clone` without a word if `f(recv, x)` has a method `clone` of its own.
 *
 * This is a small part of `signatures()`: all of the kinds by themselves, and a sample of the rest, which
 * is one kind in another, two type parameters and two calls in a row.
 */

import { beforeAll, describe, expect, it } from "vitest";
import * as ts from "typescript";

import "@typesugar/macros";

import { transformCode } from "../src/transform.js";
import {
  judge,
  OVERLOADED_CALLBACK,
  signatures,
  type Outcome,
  type Tally,
} from "./helpers/call-results.js";

/** Every kind of type by itself; of the signatures of two type parameters, those that say what `U` is. */
const IN_FULL = /^(?!two|argument|key)(?!.* of )|^two: (U|array|object)$|^argument: Awaited$/;

describe("the result of an extension call, for every kind of type", () => {
  let tally: Tally;

  beforeAll(() => {
    const some = signatures().filter(({ kind }, i) => IN_FULL.test(kind) || i % 200 === 0);
    tally = judge(
      { ts, transformCode },
      { signatures: some, receivers: { tried: 14, kept: 2 }, chains: { count: 400, seed: 1 } }
    );
  }, 60_000);

  const shown = ({ call, signature, type }: Outcome): string => `${call}  ${signature}  is ${type}`;
  const ofResult = (result: Outcome["result"]): Outcome[] =>
    tally.outcomes.filter((outcome) => outcome.result === result);

  /**
   * The exceptions, by cause. The result of an extension call itself, with nothing after it, goes by its
   * declared type. Where that is one of these, it says nothing of the methods that the value has.
   * Nor does it where a method's parameter alone shows the type (`{ add(x: T): void }`), which `inferredFrom`
   * doesn't read.
   */
  const SAYS_NOTHING =
    /^(name|array inside|overloads)|\b(infer|conditional|mapped|indexed|phantom|Readonly|Partial|Omit|Pick|Awaited|NonNullable|Extract|ReturnType|InstanceType)\b|^receiver: object, method that takes$/;
  /** And a callback that calls an overloaded function goes by the first overload. */
  const isAccepted = ({ probe, kind, after, call }: Outcome): boolean =>
    (probe === "itself" && after === "" && SAYS_NOTHING.test(kind.split(" -> ").at(-1)!)) ||
    call.includes(OVERLOADED_CALLBACK);

  it("asks enough, of signatures that TypeScript accepts", () => {
    expect(tally.signatures).toBeGreaterThan(900);
    const asked = tally.outcomes.filter(({ result }) => !/dropped|skipped/.test(result));
    expect(asked.length).toBeGreaterThan(6000);
  });

  it("never calls the wrong function without a warning, but for a declared type that says nothing", () => {
    const wrong = ofResult("wrong");
    expect(wrong.filter((outcome) => !isAccepted(outcome)).map(shown)).toEqual([]);
    // The exception is still one.
    expect(wrong.length).toBeGreaterThan(0);
  });

  it("nor for a method that an array has and a readonly one doesn't", () => {
    const ofArrays = signatures().filter(
      ({ kind, texts: [text] }) => !kind.includes(" of ") && text.startsWith("<T extends readonly")
    );
    const { outcomes } = judge(
      { ts, transformCode },
      { signatures: ofArrays, method: "reverse", receivers: { tried: 14, kept: 2 } }
    );
    const wrong = outcomes.filter(({ result, probe }) => result === "wrong" && probe !== "itself");
    expect(wrong.map(shown)).toEqual([]);
    expect(outcomes.filter(({ own, result }) => own && result === "right").length).toBeGreaterThan(
      100
    );
  }, 60_000);

  it("never leaves a call that fails without a warning, but for a part that is `any`", () => {
    const isKnown = ({ kind, call }: Outcome): boolean =>
      // `Parameters` is declared as `any`, and `(a) => [a]` makes an array of them: its `a` has no type.
      kind.includes("Parameters") ||
      /\(\(a\) => .*\[0\]/.test(call) ||
      // TypeScript takes `T & Tag extends { v: infer V } ? V : Money` for a `Money`, whatever `T` is.
      kind === "member: conditional, intersection";
    const broken = ofResult("broken").filter((outcome) => !isKnown(outcome));
    expect(broken.map(shown)).toEqual([]);
  });
});
