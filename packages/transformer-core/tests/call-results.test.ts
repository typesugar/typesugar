/**
 * What typesugar takes the result of an extension call to be, for signatures made of every kind of
 * type node, by what TypeScript says of the plain call: `recv.f(x).clone()` must not call the
 * extension `clone` without a word if `f(recv, x)` has a method `clone` of its own.
 *
 * This is a small part of `signatures()`: all of the kinds by themselves, and a sample of one in
 * another, of two type parameters and of two calls in a row.
 */

import { beforeAll, describe, expect, it } from "vitest";
import * as ts from "typescript";

import "@typesugar/macros";

import { transformCode } from "../src/transform.js";
import { judge, signatures, type Outcome, type Tally } from "./helpers/call-results.js";

describe("the result of an extension call, for every kind of type", () => {
  let tally: Tally;

  beforeAll(() => {
    const all = signatures();
    const isSimple = (kind: string): boolean => /^(result|receiver): (?!.* of )/.test(kind);
    const some = all.filter(({ kind }, i) => isSimple(kind) || i % 60 === 0);
    tally = judge(
      { ts, transformCode },
      { signatures: some, receivers: 1, simple: 5, chains: { count: 150, seed: 1 } }
    );
  }, 60_000);

  const shown = ({ call, signature, type }: Outcome): string => `${call}  ${signature}  is ${type}`;
  const ofResult = (result: Outcome["result"]): Outcome[] =>
    tally.outcomes.filter((outcome) => outcome.result === result);

  /**
   * The one exception, accepted by cause: the result of an extension call itself, with nothing after
   * it, goes by its declared type. Where that is one of these, it says nothing of the methods that
   * the value has.
   */
  const SAYS_NOTHING =
    /\b(infer|conditional|mapped|indexed|Readonly|Partial|Omit|Pick|Awaited|NonNullable|Extract|ReturnType|InstanceType)\b/;
  const isAccepted = ({ probe, kind }: Outcome): boolean =>
    probe === "itself" && SAYS_NOTHING.test(kind.split(" -> ").at(-1)!);

  it("asks enough, of signatures that TypeScript accepts", () => {
    expect(tally.signatures).toBeGreaterThan(600);
    expect(tally.outcomes.length).toBeGreaterThan(3500);
  });

  it("never calls the wrong function without a warning, but for a declared type that says nothing", () => {
    const wrong = ofResult("wrong");
    expect(wrong.filter((outcome) => !isAccepted(outcome)).map(shown)).toEqual([]);
    // The exception is still one.
    expect(wrong.length).toBeGreaterThan(0);
  });

  it("never leaves a call that fails without a warning", () => {
    expect(ofResult("broken").map(shown)).toEqual([]);
  });
});
