# PEP-061: WebAssembly Interop and Rust-Backed Libraries

**Status:** Draft (2026-10-20; use-case evidence added 2026-12-06), exploration,
on the backlog. Nothing is implemented. Not a 1.0 item.
**Date:** 2026-10-20
**Author:** Claude (with Dean Povey)
**Related:** [PEP-060](PEP-060-architecture-for-1.0.md) (1.0 architecture),
[PEP-042](PEP-042-fusion-kernels.md) (fusion kernels),
[PEP-048](PEP-048-package-triage.md) (package triage), the Turf case study
([typesugar/turf-typesugar](https://github.com/typesugar/turf-typesugar))

## Context

TypeScript reaches a WebAssembly module through generated JavaScript glue and a
`.d.ts`: wasm-bindgen (and `tsify`) for Rust, embind for Emscripten, AssemblyScript's
own bindings, or napi-rs for native Node addons. Numbers cross the boundary cheaply.
Anything structured is either serialized (often JSON or serde through
`serde-wasm-bindgen`) or written into the module's linear memory as bytes at
offsets. The recurring costs:

1. **Marshalling.** Serializing structs across the boundary dominates small calls.
2. **Hand-written memory layout.** Reading a struct out of linear memory means offset
   arithmetic over `Float64Array`/`DataView` views: fast, but error-prone and
   unreadable.
3. **Boundary-crossing overhead.** One call per operation (`a.add(b).mul(c)`) costs
   more than the work for small values.
4. **Manual lifetimes.** WASM-side objects must be `free()`d by hand.
5. **Drift.** Nothing checks at build time that the `.d.ts` matches what the module
   really exports.

typesugar can't make the WASM code faster. It can make the TypeScript side of the
boundary cost what hand-written code costs, while reading like ordinary typed code.
That is the same promise typesugar makes elsewhere, applied to a place where the
hand-written version is particularly painful.

## Use cases

### 1. Zero-cost typed views over linear memory (the strongest fit)

```typescript
/** @derive(WasmLayout) */
interface Particle {
  x: number; // f64
  y: number; // f64
  mass: number; // f32 (via a field annotation)
  alive: boolean; // u8
}

const ps = ParticleArray.view(memory, ptr, count); // generated
ps[i].x += ps[i].vx * dt;
// compiles to: f64[(ptr >> 3) + i * 4 + 0] += f64[(ptr >> 3) + i * 4 + 2] * dt
```

A derive computes the layout (offsets, alignment, padding, array-of-structs or
struct-of-arrays) at compile time and rewrites field access to typed-array
indexing. It would also emit the matching Rust `#[repr(C)]` struct, or check
against one, so both sides agree.

**Pitfall the design must handle:** `memory.grow()` detaches the old
`ArrayBuffer`, so cached views go stale silently. Generated code must re-derive
views after any call that can grow memory, or read through a buffer getter that
the optimizer can hoist.

### 2. Build-time binding checks

`includeBytes` already embeds a `.wasm` file at build time. A `comptime` step
could parse the module's export and import sections and fail the build when the
TypeScript declarations don't match the module (names, arity, value types). It
could also generate the declarations.

TypeScript 7.1's `import source mod from "./x.wasm"` doesn't cover this. It types
`mod` as `AbstractModuleSource`, and reading an export that doesn't exist is not
an error (checked 2026-12-22 on 7.1). It could later replace `includeBytes` as
the way to load the module.

### 3. Batching boundary crossings

fusion's expression templates can turn `a * b + c` on WASM-backed vectors into one
call to a fused kernel instead of one crossing per operator, the way Blitz++ and
Eigen fuse loops in C++.

### 4. Lifetimes

`@derive(Disposable)` for WASM handles, so `using v = Vec3.new(...)` frees on scope
exit, with a `FinalizationRegistry` fallback that warns on leaks in development.

## Rust-backed libraries with typesugar interfaces

Dean's addition: typesugar-enabled packages that wrap good Rust crates behind
idiomatic TypeScript, using typesugar for the interface:

- **Operators.** `@op` instances so `a + b` and `m * v` work on WASM-backed
  vectors and matrices (e.g. over `glam` or `nalgebra`).
- **Typeclass instances.** `Eq`, `Ord`, `Show`, `Hash`, `Numeric` for the wrapped
  types, so they work with `summon`, `@derive` on user types that contain them, and
  the rest of the typeclass ecosystem.
- **Layouts.** Use case 1 for bulk data (point clouds, meshes, particle systems,
  time series).
- **Lifetimes.** Use case 4.

Candidate crates, in rough order of how well they show off the idea:

| Crate                         | Package idea                           | Why                                                                                        |
| ----------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------ |
| `glam` / `nalgebra`           | vector and matrix types                | operator overloading plus fused kernels; easy to benchmark against gl-matrix               |
| `geo`                         | geometry (area, simplify, boolean ops) | compare directly with the Turf case study's pure-TS numbers                                |
| `regex` / `fancy-regex`       | linear-time regex                      | no ReDoS, same API shape as a tagged template                                              |
| `rapier`                      | physics                                | bulk layouts and per-step batching (rapier already ships WASM bindings to compare against) |
| `image` / `fast_image_resize` | image ops                              | large buffers through zero-copy views                                                      |

The question each one answers: when the TypeScript side uses typesugar, does a
WASM-backed library beat (a) a pure-TypeScript library and (b) the same crate
behind plain wasm-bindgen glue, for realistic call sizes?

## Use cases (evidence)

Investigated 2026-12-06. The benchmark and working notes are outside this repo;
the numbers below are the results.

| Candidate                                                    | Evidence                                                                                                                                                                                                                                                                                                                                                                                                         | Verdict                                                                                      |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Rapier's TypeScript bindings                                 | Getters allocated a `RawVector` and a JS `Vector` per call. [rapier.js #337](https://github.com/dimforge/rapier.js/pull/337) (merged 2026-06-04) hand-wrote a shared `Float32Array` scratch buffer and an optional `target`: 52.8 → 14.1 ms in Chrome 138 and 173 → 7 ms in Firefox Nightly 142 for 1,000 bodies. Phase 2 (character controller, contacts, rays, shapes) and every vector setter still allocate. | First case study: use cases 1 and 2, measured against the maintainers' own hand-written code |
| WASM SIMD for PEP-042 kernels                                | On an arm64 Mac under Node 22.23, at 2,880 and 288,000 `f32` elements, scalar WASM ran typed-array loops at 1.0–1.4× V8; `f32x4` SIMD ran them 4.3–9.2× faster, about 2–5× once a per-call copy in and out is counted.                                                                                                                                                                                           | Second: an experiment under PEP-042                                                          |
| Dean's repitch (BotTB vocal editor)                          | The only TypeScript DSP is the browser PSOLA preview, already 640× realtime; a wasm-bindgen copy would add about 1.5% per job. The motive for Rust there is keeping the browser preview identical to the Python render, and the binding is five functions over flat buffers that wasm-bindgen already handles.                                                                                                   | Not a typesugar case                                                                         |
| oxc-parser                                                   | "Raw transfer" generates JS readers from the Rust AST layout, so use case 1 exists in the wild, generated from the Rust side (64-bit native only, not wasm32).                                                                                                                                                                                                                                                   | Prior art for the `WasmLayout` design                                                        |
| Automerge, Loro, photon-rs                                   | Manual `free()` is the main complaint. wasm-bindgen now generates `Symbol.dispose` ([#4118](https://github.com/rustwasm/wasm-bindgen/pull/4118)) and registers objects with `FinalizationRegistry`.                                                                                                                                                                                                              | Use case 4 is mostly covered upstream                                                        |
| sql.js, DuckDB-WASM, ffmpeg.wasm, jSquash, swc, lightningcss | C/C++ through Emscripten, or one string or file per call; the boundary costs little next to the work.                                                                                                                                                                                                                                                                                                            | No case                                                                                      |

Retime (BotTB's drum retiming tool in mix-assist) is all Python, so it has no TypeScript binding to improve.

## Exploration plan

1. **Survey.** Done 2026-12-06 (above).
2. **Rapier experiment** (size M). In a fork of `dimforge/rapier` (rapier.js was
   archived on 2026-07-12 and moved into the `typescript/` directory there),
   generate the Phase 1 rigid-body getters from one declaration with a prototype
   `WasmLayout` derive and the build-time binding check (use cases 1 and 2).
   - Success: same timings as the hand-written getters in #337's study, fewer
     lines, and a build failure when a Rust export changes.
   - Kill: generated code is slower, or no shorter than the hand-written
     pattern.
   - If it succeeds, generate Phase 2 and offer it upstream as the public case
     study.
3. **SIMD kernel experiment** (size M, filed under PEP-042). Hand-write the WASM
   the macro would emit for two PEP-042 kernels, and run it in Chrome, Safari and
   Node at 2,880 and 288,000 elements, with and without copies. Kill it if the
   end-to-end gain is under 2× in any of the three.
4. **Decide** whether this becomes a supported package family, a guide plus
   examples, or nothing. The `glam` vector pilot (operators, typeclass
   instances, fused kernels) waits for this decision.

## Open questions

- Packaging: ship `.wasm` inside npm packages (size; bundler and loader
  differences), or let users bring the module?
- Async instantiation: top-level `await` constrains how a library can initialise.
- Threads and `SharedArrayBuffer`: views over shared memory, and the cross-origin
  isolation requirement in browsers.
- Should `WasmLayout` also target `DataView` for unaligned or mixed-endian data
  (file formats, network protocols)? That is a separate use with no WASM involved.
- napi-rs (native Node addons) has the same interface problem without linear memory.
  Is it in scope?
- How much of this fits typesugar's activation model (PEP-052)? Layout access
  rewriting is a new kind of property-access rewrite and needs its own opt-in.

## Not in scope

General compilation of TypeScript to WASM: scalar WASM runs typed-array loops
at 1.0–1.4× V8 (see Use cases (evidence)), and AssemblyScript and Porffor
already explore the general problem. The
one exception, SIMD for PEP-042's numeric kernels, belongs to PEP-042. Running
typesugar macros inside AssemblyScript source is also out of scope.
