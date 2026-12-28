# HKT encoding: type-checking benchmark

What `tsc --noEmit` costs for one program of about 200 lines, written three ways:

```bash
pnpm tsx tests/benchmarks/hkt-perf/measure.ts --iterations 10
```

| Folder                | How it writes "`F` applied to `A`"                                                                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `typesugar-encoding/` | `Kind<F, A>` of `@typesugar/type-system`, read from its source: a conditional type that stays open while `F` is a type parameter, and is the data type once `F` is known |
| `effect-encoding/`    | Effect's `TypeLambda`, with a `Kind` of five type parameters                                                                                                             |
| `preprocessed/`       | Not at all: each function is written for `Option`, `Array` and so on. The baseline                                                                                       |

## Results

TypeScript 6.0.3, 28 December 2026. Types and instantiations are the program's own, from `--extendedDiagnostics`, and don't vary between runs.

| Folder                | Types | Instantiations |
| --------------------- | ----- | -------------- |
| `preprocessed/`       | 745   | 1,392          |
| `typesugar-encoding/` | 1,636 | 4,317          |
| `effect-encoding/`    | 1,599 | 6,079          |

At this size the time says nothing: nearly all of it is `tsc` starting and reading its library. What the encoding costs in a larger program is measured on fp's and effect's sources, in [PEP-062, Wave 4](../../../peps/PEP-062-typeclass-dispatch-everywhere.md).
