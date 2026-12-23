import "typesugar/required";
import { wasmModule } from "typed-wasm-probe";
interface Physics {
  add(a: number, b: number): number;
}
const physics = await wasmModule<Physics>("../src/physics.wasm")({ env: { log: () => {} } });
physics.ad(1, 2);
physics.add("1", 2);
await wasmModule<Physics>("../src/physics.wasm")({ env: { lgo: () => {} } }); // only the expanded check sees this one
