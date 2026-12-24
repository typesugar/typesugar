// Values whose type only the expanded code has, put in an @opaque type: the
// names a comprehension and a match pattern bind. The constructor's type comes
// from the expanded argument (PEP-060 item 3 W2).
import "typesugar";
import "@typesugar/std/syntax/do";
import { match } from "@typesugar/std";
import { Box } from "./boxes";

type Job = { kind: "run"; seconds: number } | { kind: "skip" };

export const later = seq: {
  n << Promise.resolve(3);
} yield: Box(n);
export const laterBox: Promise<Box<number>> = later;
export const /*!TS2322@expanded*/laterText: Promise<Box<string>> = later;

export const duration = (job: Job) =>
  match(job)
    .case({ kind: "run", seconds })
    .then(Box(seconds))
    .case({ kind: "skip" })
    .then(Box(0));
export const durationBox: Box<number> = duration({ kind: "skip" });
export const /*!TS2322*/durationText: Box<string> = duration({ kind: "skip" });
