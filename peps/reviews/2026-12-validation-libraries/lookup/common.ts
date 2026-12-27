import type { StandardSchemaV1 as Std } from "@standard-schema/spec";
export type Output<S> = S extends {
  readonly "~standard": { readonly types?: { readonly output: infer A } | undefined };
}
  ? A
  : S extends (x: any, ...r: any[]) => x is infer A
    ? A
    : unknown;
export type Settled<A> = [A][A extends unknown ? 0 : never];
export interface Schema<S, A = Output<S>> {
  readonly run: (s: S, d: unknown) => A;
}
export interface Schema1<S> {
  readonly run: (s: S, d: unknown) => Output<S>;
}
export type { Std };
