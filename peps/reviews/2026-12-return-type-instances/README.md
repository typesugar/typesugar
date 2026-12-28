# The return type picks the instance: programs and results

Evidence for [Wave 4 of PEP-062](../../PEP-062-typeclass-dispatch-everywhere.md#wave-4-the-return-type-picks-the-instance), from 28 December 2026.

`node run.mjs` checks each program with TypeScript 5.9.3, 6.0.3 and 7.1.2 from this repository's `node_modules`, once with today's `Kind` (`kind-today.ts`) and once with the new one (`kind-new.ts`). It compares the errors with the lines marked `want: error`, and fails if the new `Kind` gives others. The programs hold the calls as typesugar would write them into the checked text; nothing here runs typesugar.

All three versions give the same result. Every wanted error is there with both forms; these are the false ones:

| Program                          | What it shows                                                                                                                                                                                                                                                                 | Today's `Kind` | The new one |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ----------- |
| `programs/instances.ts`          | An instance written with the data type itself, and a subtypeclass's instance given for the typeclass                                                                                                                                                                          | 10             | 0           |
| `programs/inference.ts`          | Types inferred from arguments, with `F` known and with `F` open                                                                                                                                                                                                               | 5              | 0           |
| `programs/checked-text.ts`       | What has to be in the checked text besides the instance: `F` alone, with the other type parameters left to TypeScript. Parts 1 and 2 show the forms that refuse valid calls, and part 4 the functions that the chosen form can't say; those lines are marked as wanted errors | 17             | 0           |
| `programs/data-type-instance.ts` | An instance declared for the data type, with an interface added at the end of the text                                                                                                                                                                                        | 3              | 0           |
| `published/`                     | A package with a generic function, used through its `.d.ts`                                                                                                                                                                                                                   | 3              | 0           |

## What a call without its instance says

`node wanted.mjs` reads what TypeScript 5.9.3 and 6.0.3 infer for `F` in the calls of `wanted/calls.ts`, and compares it with the comment at each call. In all 16, it is the type that the place wants, or the type of the argument that has `F` in it. The type that TypeScript gives for the place itself (`getContextualType`) has lost a part of it in three of them: in `[1].map(() => one())` for an `Option<number>[]` with `type Option<A> = A | null`, it is `number & { __kind__: number }`.

## Cost

The table in the PEP is from checking the sources of fp (at 5840147a5) and effect (at a6f909bee, the branch of #345) with plain `tsc`: as they are, and with pull request 1's changes to `Kind` and to fp's instances. Each figure is the median of five runs, on a Mac under a load of 18 to 21. Instructions and peak memory are for the whole process, from `/usr/bin/time -l`; types and instantiations are from `--extendedDiagnostics`. Check time varied more between runs (0.95 to 1.10 s on 5.9.3) than instructions did, so the PEP doesn't use it.
