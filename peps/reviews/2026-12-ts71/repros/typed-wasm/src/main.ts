import "typesugar/required";
import { owned, wasmModule } from "typed-wasm-probe";

type Body = number & { readonly __body: unique symbol };
interface Physics {
  add(a: number, b: number): number;
  add_wide(a: bigint, b: bigint): bigint;
  body_new(mass: number): Body;
  body_mass(body: Body): number;
  body_free(body: Body): void;
  live(): number;
  split(x: number): [whole: number, rest: number];
  keep(x: object): object;
  heap_base: WebAssembly.Global;
  memory: WebAssembly.Memory;
}

const masses: number[] = [];
const env = { log: (mass: number) => void masses.push(mass) };
const inferred = await wasmModule("./physics.wasm")({ env });
const physics = await wasmModule<Physics>("./physics.wasm")({ env });
{
  using a = owned(physics.body_new(2.5), physics.body_free);
  using b = owned(physics.body_new(4), physics.body_free);
  console.log("mass", physics.add(physics.body_mass(a.ptr), physics.body_mass(b.ptr)), "live", physics.live());
}
console.log("live after the block", physics.live(), "| wide", String(physics.add_wide(2n ** 40n, 1n)), "| inferred", inferred.add(1, 2), "| logged", masses.join(","));
console.log("split", physics.split(2.5).join(" + "), "| kept", physics.keep(env) === env, "| heap", physics.heap_base.value, "| memory", physics.memory.buffer.byteLength);
