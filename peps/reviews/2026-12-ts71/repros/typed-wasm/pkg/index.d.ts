export interface WasmModule {
  /** Declared form: `Exports` is checked against the file when the project builds. Inferred form (no type argument): the types come from the file, in the expanded code. */
  <Exports = any>(path: string): (imports: any) => Promise<Exports>;
  load<Imports, Exports>(url: URL): (imports: Imports) => Promise<Exports>;
}
export declare const wasmModule: WasmModule;
/** A handle freed at the end of the scope: `using body = owned(w.body_new(2), w.body_free)`. */
export declare function owned<P extends number>(ptr: P, free: (ptr: P) => void): { readonly ptr: P } & Disposable;
