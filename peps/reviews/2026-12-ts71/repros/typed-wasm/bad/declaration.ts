import "typesugar/required";
import { wasmModule } from "typed-wasm-probe";
interface Physics {
  ad(a: number, b: number): number;
  add_wide(a: number, b: number): number;
  body_new(): number;
}
export const load = wasmModule<Physics>("../src/physics.wasm");
