export interface NativeSchema {
  readonly parse: <A>(validator: (value: unknown) => value is A, data: unknown) => A;
}
