# PEP-075: One Cache, and One Record of What a Result Depends On

**Status:** Draft. The four [decisions](#decisions) are open
**Date:** 2026-12-25
**Author:** Claude (with Dean Povey)
**Related:** [PEP-072](PEP-072-macros-on-typescript-7.md) (TypeScript 7.1's checker), [PEP-074](PEP-074-copying-generic-functions.md) (specialized copies), [PEP-055](PEP-055-macro-package-discovery.md) (macro packages)
**Diagram:** [flow](PEP-075-one-cache-flow.html) (open in a browser; click a step)
**Evidence:** [scripts and measurements](reviews/2026-12-specialization-caching/README.md)

## Summary

typesugar keeps two kinds of results: on disk between runs, and in memory during one. This PEP proposes to

1. **remove three caches that nothing uses**;
2. **keep one cache on disk**, the expanded file. It makes `typesugar run` on an example take 0.6 s instead of 5.0 s;
3. **fix the four cases where it gives an old result**, by recording everything an expansion reads in one place;
4. **keep a cache in memory only if it was measured to help**, all in one form.

## The disk cache can be wrong

A project ran with `typesugar run --cache`, one thing changed, and it ran again. "No" means that the second run used the old result.

| What changed                                                    | Noticed |
| --------------------------------------------------------------- | ------- |
| A type in another file of the project                           | Yes     |
| A package's types, with a new version                           | Yes     |
| A linked sibling package's `.d.ts`, same version                | Yes     |
| A file that `comptime` reads                                    | Yes     |
| A package that only another package imports, with a new version | **No**  |
| The macro of a linked sibling package                           | **No**  |
| An environment variable that `comptime` reads                   | **No**  |
| A `TYPESUGAR_CFG_*` variable that `cfg()` reads                 | **No**  |

For example, this prints `staging` after the variable has changed to `production`:

```typescript
const target = comptime({ env: "read" }, () => process.env.TARGET);
console.log(target);
```

The cache is off by default, so only projects that turned it on are affected.

## It is worth having

Time to expand all files in a new process, in milliseconds: the median of 3, on a machine with other work running.

| Project | Files | No cache | Nothing changed | A file few import changed | A file most import changed |
| ------- | ----: | -------: | --------------: | ------------------------: | -------------------------: |
| `fp`    |    51 |     1906 |             149 |               881 of 2397 |               2289 of 2226 |
| `std`   |    65 |     1788 |              88 |              1081 of 2160 |               2632 of 2859 |
| `graph` |    10 |      603 |              14 |                           |                            |

The edits were measured in a second session, so each has its own time without a cache beside it. Writing the cache the first time added about 460 ms on `fp`, and less than 80 ms on the others.

With the type check that follows expansion (`strict`), an unchanged `fp` takes 1430 ms instead of 2535: TypeScript still reads and checks the program. That is why `check`, `build` and `watch` don't read this cache. They need the whole program anyway, and a hit would have to repeat every error and warning exactly.

## Inventory

### On disk

| Cache                                               | Holds, by what key                                                                                                                        | Out of date when                                                           | Used by                                                        | Verdict                                                               |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------- |
| Files (`DiskTransformCache`)                        | A file's expansion, source map and diagnostics, by path, checked against its text, its dependencies and a key made of version and options | A dependency's hash differs, an import leads elsewhere, or the key differs | `run --cache`, `diskCache` in the bundler plugins              | **Keep, and fix**                                                     |
| Macro results (`MacroExpansionCache`)               | One macro call's output, by the text of the call                                                                                          | Never, apart from the version and options                                  | Macros with `cacheable: true`. There are none                  | **Remove**                                                            |
| Derived code (the second level in `auto-derive.ts`) | A derived instance, by the type's structure                                                                                               | Never                                                                      | Nothing: it needs `ctx.expansionCache`, which only a test sets | **Remove**                                                            |
| Bundlers' own caches (webpack; Vitest 5)            | Our output, by their keys                                                                                                                 | They can't see our dependencies                                            | webpack gets our key; Vitest is told not to keep our files     | **Keep as is.** webpack can still miss what the four cases above miss |
| Declarations for tsup (`.tsup/typesugar-dts`)       | `.d.ts` files on their way to the bundle                                                                                                  | Emptied on each build                                                      | tsup                                                           | **Keep.** It is a work folder                                         |

### In memory

| Cache                                                                       | Holds                                                 | Out of date when                                          | Measured                                                                               | Verdict                                                            |
| --------------------------------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Files (`TransformCache`)                                                    | The same as on disk, for the editor and dev servers   | The same test as on disk                                  | Not separately                                                                         | **Keep**, sharing the disk cache's test                            |
| Its layer of preprocessed text                                              | Text after the higher-kinded types are rewritten      |                                                           | No callers. `virtual-host.ts` has the one in use                                       | **Remove**                                                         |
| `watch`: the last output and reads of each file                             | Diagnostics, and what each file read in others        | A file it read changed                                    | Not separately                                                                         | **Keep.** Its record of reads is the start of the one below        |
| Indexes for a program: opaque types, typeclasses, bound names, constructors | What a scan of all files found                        | The program is replaced                                   | The first two take 2 to 13 ms to build and are asked 363 to 26,237 times for a package | **Keep**                                                           |
| About 22 more, for a program, a file or a declaration                       | Answers derived from a declaration                    | The program is replaced                                   | 1 to 1,000 ms for a package, except one that saves about 6 s on `fp`                   | **Keep**                                                           |
| About 130 other `WeakMap`s                                                  | Mixed: caches, and records such as "already reported" | The program or node is gone                               | Under 1 ms in each of the seven packages measured                                      | **Go through them**: a record stays, a cache that never helps goes |
| Macro packages, `package.json` files, hashes of files                       | What was read, by path                                | Some never in a process. Hashes: the file's time and size | Not measured                                                                           | **Keep**, with the path resolved                                   |
| TypeScript 7.1's answers ([PEP-072](PEP-072-macros-on-typescript-7.md))     | Each answer of the 7.1 checker, for one snapshot      | Every edit makes a new snapshot                           | Without it the layer uses 2.35 times the CPU of PEP-071 Wave 2; with it, 1.33          | **Keep**                                                           |

The time a `WeakMap` saves is its hits times the mean cost of a miss, so large numbers are extrapolations, not measured times.

[docs/PERFORMANCE.md](../docs/PERFORMANCE.md) describes four layers. The first and the fourth are the ones that nothing uses.

## Proposal

### 1. What is kept on disk is a whole file's result

A macro call's result can rest on any type the checker gave it. Recording that for each call costs more than expanding the call. For a file it is already recorded.

A specialized copy ([PEP-074](PEP-074-copying-generic-functions.md)) and a built generic instance ([PEP-073](PEP-073-generic-instances.md)) are part of their file's output, so they need no cache of their own.

### 2. One record of what an expansion read

Today there are three: files that macros read (`file-dependencies.ts`), facts read in other files (`cross-file-facts.ts`), and the imports that the pipeline follows. Each host combines them in its own way. They become one record, with these kinds:

| Kind                          | Recorded when                                        | Compared by                                                                           |
| ----------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------- |
| File                          | An import leads to it, or a macro reads it           | Its hash                                                                              |
| Import                        | It is followed                                       | Where it leads now                                                                    |
| Installed package             | **The program loaded any file of it**                | The name and version in its `package.json`                                            |
| Macro module                  | **A macro of it ran**                                | The package's version if installed. The hash of its files if linked or in the project |
| Environment variable, setting | **`comptime`, `cfg()` or `config.when` asks for it** | Its value's hash, so that no secret is written to disk by the record                  |

The three kinds in bold fix the four cases. Every host, `watch` and the bundler plugins included, asks one function whether a record still holds.

**The key** then has only what applies to every file: typesugar's version, the format's version, the compiler options and the checker. The settings that are listed one by one in the key today become recorded reads, so a new setting can't be forgotten there.

An error or warning is stored with its severity, as today. A release that changes a severity also changes the version, so the old one isn't shown.

**A macro that reads the world some other way** isn't covered, for example with its own `fs` import. The macro guide says to read through `ctx` or `comptime`.

### 3. In memory: for one program, by declaration

Every cache has the same form: a `WeakMap` from the program, then from a declaration's symbol or node. That is CLAUDE.md's rule already. One helper makes them, and a test counts hits in the same way as the script here. A new cache says in its pull request what it saves.

### 4. TypeScript 7.1

A 7.1 snapshot takes the place of the program: its answers live as long as it does. An edit starts with none, and PEP-072 found that this makes some edits slower than they are on TypeScript 6. Carrying answers over is PEP-072's Wave 4, and the record above doesn't make it safe: an answer can depend on files that no expansion names.

## Plan

| Wave                           | Size | Work                                                                                                                                                                                                                                                                                                       | Stop if                                                                                                                        |
| ------------------------------ | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| **1. Remove**                  | S    | The macro cache with `cacheable`, `cacheDir`, `ctx.expansionCache` and its exports; the derive cache's disk level; the unused layer and helpers. The docs that describe them. CLAUDE.md's entry for `transformer.ts`, and half of the one for `auto-derive.ts`, which allow code to be parsed from strings | A package on npm sets `cacheable: true` and measures a gain                                                                    |
| **2. The record**              | M    | The three new kinds, and one record for all hosts. The eight cases above as tests                                                                                                                                                                                                                          | Checking the record makes an unchanged `fp` take more than twice its 149 ms. Then installed packages go by the lockfile's hash |
| **3. The caches in memory**    | M    | The helper, and the 130 or so that saved nothing. Measured before and after                                                                                                                                                                                                                                | A package gets slower by more than the noise. Then that cache stays                                                            |
| **4. `run` caches by default** | S    | After a release with Wave 2, if [D3](#decisions) is yes                                                                                                                                                                                                                                                    | Anyone reports an old result from Wave 2's cache                                                                               |

Wave 2 fixes wrong output, and is worth doing even if the rest isn't.

## Decisions

| Question                                                                       | Recommendation             | Example                                                                                                                                                       |
| ------------------------------------------------------------------------------ | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D1.** Remove `cacheable`, `cacheDir` and `MacroExpansionCache` from the API? | Yes, with no deprecation   | `defineExpressionMacro({ name: "sql", cacheable: true, … })` becomes a type error. Delete the line: the file's cache covers it                                |
| **D2.** What does a cached file do with the time?                              | Keep the time of expansion | `const BUILT = comptime(new Date().toISOString())` stays the same until the file or something it read changes. The other choice is never to cache such a file |
| **D3.** Does `typesugar run` use the cache without being asked, after Wave 2?  | Yes, one release later     | `typesugar run script.ts` a second time: 0.6 s instead of 5.0 s, and a `.typesugar-cache` folder. `--no-cache` turns it off. The bundler plugins stay opt-in  |
| **D4.** Do `check`, `build` and `watch` stay without a disk cache?             | Yes                        | `typesugar check` twice in a row does the same work twice. Most of it is TypeScript's own, which this cache can't save                                        |
