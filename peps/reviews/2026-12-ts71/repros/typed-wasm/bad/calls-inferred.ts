import "typesugar/required";
import { wasmModule } from "typed-wasm-probe";
const physics = await wasmModule("../src/physics.wasm")({ env: { log: () => {} } });
physics.ad(1, 2);
physics.add("1", 2);
await wasmModule("../src/physics.wasm")({ env: { lgo: () => {} } });
