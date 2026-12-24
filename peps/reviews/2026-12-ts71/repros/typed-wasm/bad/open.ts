import "typesugar/required";
import { wasmModule } from "typed-wasm-probe";
import type { Elsewhere } from "./elsewhere.js";
interface Loose {
  memory: string;
  heap_base: number;
  add(a: any, b: number): number;
  add_wide(a: bigint, b: bigint): bigint;
  add_wide(a: number, b: number): number;
  split(x: number): number;
  body_mass(body: number): never;
}
export const loose = wasmModule<Loose>("../src/physics.wasm");
export const generic = <T>() => wasmModule<T>("../src/physics.wasm");
export const indexed = wasmModule<Record<string, (...a: number[]) => number>>("../src/physics.wasm");
export const either = wasmModule<Loose | Elsewhere>("../src/physics.wasm");
export const elsewhere = wasmModule<Elsewhere>("../src/physics.wasm");
