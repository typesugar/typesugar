export interface TypeFunction {
  readonly __kind__: unknown;
  readonly _: unknown;
}
export type Kind<F, A> = [F] extends [TypeFunction]
  ? (F & { readonly __kind__: A })["_"]
  : F & { readonly __kind__: A };
export interface HigherKinded<F> {
  readonly _F?: F;
}
