# Specialization and caching: measurements

Evidence for [PEP-074](../../PEP-074-copying-generic-functions.md) and [PEP-075](../../PEP-075-one-cache.md). Measured on `main` at 4ae26240d on 25 December 2026, on an Apple M5 Pro with 18 cores and Node 22.23.2 and 26.15.0. Other work was running. Files with times record the machine's load, except `weakmaps.txt`.

Build a checkout first (`pnpm install && pnpm build`). `<repo>` below is its path.

| Question                                           | Command, in `scripts/`                                                             | Result in `data/`                                            |
| -------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Which calls are skipped, and why; which are copied | `node skipped.mjs <repo> <out.json>`                                               | `skipped.json`                                               |
| Speed by number of types                           | `node runtime/run.mjs <node> <out.json>`, then `node runtime/table.mjs <out.json>` | `runtime-node22.json`, `runtime-node26.json`                 |
| Speed for every ordered pair of types              | `node runtime/pairs.mjs <node> <out.json>`                                         | `pairs-node22.json`, `pairs-node26.json`, `pairs-node26.txt` |
| A copy in a function against one in the module     | `node runtime/placement.mjs`                                                       | `placement-node22.txt`, `placement-node26.txt`               |
| Bundle size                                        | `node bodies/sizes.mjs <repo> bodies/shared.ts bodies/loops.ts`                    | `sizes.txt`                                                  |
| Is a package's instance copied, by how it resolves | `node bodies/linked.mjs <repo>`                                                    | `linked.txt`                                                 |
| What the disk cache saves                          | `node cache/disk.mjs <repo>`                                                       | `disk-cache.txt`                                             |
| The same after an edit, and for `typesugar run`    | `node cache/edits.mjs <repo>`                                                      | `edits.txt`                                                  |
| Which changes the disk cache misses                | `node cache/stale.mjs <repo>`                                                      | `stale.txt`                                                  |
| What each `WeakMap` saves                          | `node cache/weakmaps.mjs <repo> [package folder…]`                                 | `weakmaps.txt`                                               |

## Notes

- **The prototype for loops** is `bodies/prototype.patch`, to apply to `packages/transformer-core`. `PROTO=1` removes the check on loops and other statements; `PROTO=2` also makes one copy for each instance in the module. The files in `bodies/` cover each kind of statement (`loops.ts`), sharing (`shared.ts`), calls inside functions (`nested.ts`) and a type parameter in a body (`today.ts`, which fails without the prototype too). It is not meant to be merged.
- **In the speed files**, `dict` passes the instance, `bound` is a copy that names it, and `inline` is a copy with the methods written in.
- **`effect-service` shows "NO" under "same output"** in `disk-cache.txt` because it evaluates `new Date()` at compile time. No other line differs.
- **"ms saved" by a `WeakMap`** is its hits times the mean time from a miss to the store that follows. That time includes work nested in it, so the figures rank the caches; they don't add up.
