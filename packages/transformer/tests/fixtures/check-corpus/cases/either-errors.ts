// `seq:` over Either keeps the type of the errors.
import "typesugar";
import "@typesugar/std/syntax/do";
import { type Either, isRight, Left, Right } from "@typesugar/fp";

const parse = (s: string): Either<string, number> =>
  s === "" ? Left("empty") : Right(s.length);
const show = (e: Either<string, number>): string => (isRight(e) ? `${e.right}` : e.left);

const sum = seq: { a << parse("1"); b << parse("22") } yield: (a + b);
export const shown = show(sum);

export function add(x: string, y: string): Either<string, number> {
  return seq: { a << parse(x); b << parse(y) } yield: (a + b);
}
