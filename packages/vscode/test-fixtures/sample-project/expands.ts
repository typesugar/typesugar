import { pipe } from "typesugar";

export const answer = pipe(41, (n: number) => n + 1);
