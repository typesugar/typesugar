# PEP-075: One Cache, and One Record of What a Result Depends On

**Status:** Accepted. Dean decided the four [questions](#decisions) on 26 December 2026. All three waves are built (#321, #323, and Wave 3)
**Date:** 2026-12-25
**Author:** Claude (with Dean Povey)
**Related:** [PEP-072](PEP-072-macros-on-typescript-7.md) (TypeScript 7.1's checker), [PEP-074](PEP-074-copying-generic-functions.md) (specialized copies), [PEP-055](PEP-055-macro-package-discovery.md) (macro packages)
**Diagram:** [flow](PEP-075-one-cache-flow.html) (open in a browser; click a step)
**Evidence:** [scripts and measurements](reviews/2026-12-specialization-caching/README.md)

## Summary

typesugar keeps results on disk between runs, and in memory during one. One rule decides the rest: **a run with the cache gives what a run without it gives**, apart from the [known gaps](#2-one-record-of-what-an-expansion-read). This PEP decides to

1. **remove three caches that nothing uses**;
2. **keep one cache on disk**, of expanded files. It makes `typesugar run` on an example take 0.3 s instead of 2.0 s;
3. **fix the twelve kinds of change after which it gave an old result**, by recording everything an expansion reads in one place, and by not keeping a file whose expansion reads something that can't be recorded, such as the clock;
4. **leave the caches in memory as they are**, with one rule for new ones.

## The disk cache could be wrong

Before Wave 2, a project ran with `typesugar run --cache`, one thing changed, and it ran again. "No" means that the second run used the old result. With Wave 2 all sixteen are noticed, and each is a test.

| What changed                                                    | Noticed |
| --------------------------------------------------------------- | ------- |
| A type in another file of the project                           | Yes     |
| A package's types, with a new version                           | Yes     |
| A linked sibling package's `.d.ts`, same version                | Yes     |
| A file that `comptime` reads                                    | Yes     |
| A package that only another package imports, with a new version | **No**  |
| An installed package's types, patched at the same version       | **No**  |
| The macro of a linked sibling package                           | **No**  |
| A dependency of a macro package, with a new version             | **No**  |
| A new file in the project that adds to a global type            | **No**  |
| A file of the project that starts to add to a global type       | **No**  |
| A file of the project that starts to import a package that does | **No**  |
| A file that `comptime` looked for and didn't find, now there    | **No**  |
| An environment variable that `comptime` reads                   | **No**  |
| A `TYPESUGAR_CFG_*` variable that `cfg()` reads                 | **No**  |
| A setting in the config file that `config.when()` reads         | **No**  |
| A `TYPESUGAR_*` variable that `config.when()` reads             | **No**  |

For example, this printed `staging` after the variable has changed to `production`:

```typescript
const target = comptime({ env: "read" }, () => process.env.TARGET);
console.log(target);
```

The cache was off by default then, so only projects that turned it on were affected.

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

| Cache                                               | Holds, by what key                                                                                                                        | Out of date when                                                           | Used by                                                        | Verdict                                                                          |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Files (`DiskTransformCache`)                        | A file's expansion, source map and diagnostics, by path, checked against its text, its dependencies and a key made of version and options | A dependency's hash differs, an import leads elsewhere, or the key differs | `run`, `diskCache` in the bundler plugins                      | **Keep, and fix**                                                                |
| Macro results (`MacroExpansionCache`)               | One macro call's output, by the text of the call                                                                                          | Never, apart from the version and options                                  | Macros with `cacheable: true`. There are none                  | **Remove**                                                                       |
| Derived code (the second level in `auto-derive.ts`) | A derived instance, by the type's structure                                                                                               | Never                                                                      | Nothing: it needs `ctx.expansionCache`, which only a test sets | **Remove**                                                                       |
| Bundlers' own caches (webpack; Vitest 5)            | Our output, by their keys                                                                                                                 | They can't see our dependencies                                            | webpack gets our key; Vitest is told not to keep our files     | **Keep.** A file that isn't kept on disk is marked not cacheable for webpack too |
| Declarations for tsup (`.tsup/typesugar-dts`)       | `.d.ts` files on their way to the bundle                                                                                                  | Emptied on each build                                                      | tsup                                                           | **Keep.** It is a work folder                                                    |

### In memory

| Cache                                                                   | Holds                                                 | Out of date when                                          | Measured                                                                      | Verdict                                                     |
| ----------------------------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Files (`TransformCache`)                                                | The same as on disk, for the bundler plugins          | The same test as on disk                                  | Not separately                                                                | **Keep**, sharing the disk cache's test                     |
| Its layer of preprocessed text                                          | Text after the higher-kinded types are rewritten      |                                                           | No callers. `virtual-host.ts` has the one in use                              | **Remove**                                                  |
| Files, in the editor plugin and in the playground                       | Each has its own, by file                             | The version of the file or of one it depends on           | Not measured                                                                  | **Keep.** An editor asks about versions, not hashes         |
| `watch`: the last output and reads of each file                         | Diagnostics, and what each file read in others        | What it read there says something else                    | Not separately                                                                | **Keep.** Its record of reads is the start of the one below |
| Two indexes of a program: opaque types and typeclasses                  | What a scan of all files found                        | The program is replaced                                   | They take 2 to 60 ms to build and are asked 363 to 26,237 times               | **Keep**                                                    |
| About 35 more `WeakMap`s, for a program, a file or a declaration        | Answers derived from a declaration                    | The program is replaced                                   | 1 ms to 6 s each, in seven packages and 77 example files                      | **Keep**                                                    |
| The other `WeakMap`s, of about 135 in the source                        | Mixed: caches, and records such as "already reported" | The program or node is gone                               | Under 1 ms each in those programs, which may not use them much                | **Keep**                                                    |
| Macro packages, `package.json` files, hashes of files                   | What was read, by path                                | Some never in a process. Hashes: the file's time and size | Not measured                                                                  | **Keep**                                                    |
| TypeScript 7.1's answers ([PEP-072](PEP-072-macros-on-typescript-7.md)) | Each answer of the 7.1 checker, for one snapshot      | Every edit makes a new snapshot                           | Without it the layer uses 2.35 times the CPU of PEP-071 Wave 2; with it, 1.33 | **Keep**                                                    |

The time a `WeakMap` saves is its hits times the mean cost of a miss, so these figures are extrapolations, not measured times.

[docs/PERFORMANCE.md](../docs/PERFORMANCE.md) describes four layers. The first and the fourth are the ones that nothing uses.

## Proposal

### 1. What is kept on disk is a whole file's result

A macro call's result can rest on any type the checker gave it. Recording that for each call costs more than expanding the call. For a file it is already recorded.

A specialized copy ([PEP-074](PEP-074-copying-generic-functions.md)) and a built generic instance ([PEP-073](PEP-073-generic-instances.md)) are part of their file's output, so they need no cache of their own.

### 2. One record of what an expansion read

There were three: files that macros read (`file-dependencies.ts`), facts read in other files (`cross-file-facts.ts`), and the imports that the pipeline follows. They are one record now (`result-record.ts`). The entries in bold fix the twelve cases.

| Kind                                                            | Recorded when                                                                                                  | Still holds if                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| File                                                            | An import leads to it, or a macro reads it                                                                     | Its hash is the same                                                                                                                                                                                                                                                                                                                                                                                |
| Import                                                          | It is followed                                                                                                 | It leads to the same file                                                                                                                                                                                                                                                                                                                                                                           |
| **Looking for a file, or listing a folder**                     | `comptime` does so                                                                                             | The answer is the same                                                                                                                                                                                                                                                                                                                                                                              |
| **What the project's files declare or bring in for every file** | Always                                                                                                         | Their global declarations, imports and `/// <reference>` lines are the same. Only files that are new or have another hash are looked at again                                                                                                                                                                                                                                                       |
| **Installed packages**                                          | Always                                                                                                         | The package manager's own list of what is installed is the same: `node_modules/.pnpm/lock.yaml`, `node_modules/.package-lock.json`, `.yarn-state.yml` or `.yarn-integrity`, for the project and for each folder that a linked package is in. A linked package that only an installed one imports has its files in the record. Without one: the name and version of every package the program loaded |
| **A linked or project macro package**                           | Always; it is loaded once                                                                                      | The hashes of the files it loaded are the same                                                                                                                                                                                                                                                                                                                                                      |
| **Environment variable**                                        | `comptime` asks for it                                                                                         | Its value has the same hash                                                                                                                                                                                                                                                                                                                                                                         |
| **The project, as a list of files or types**                    | A macro looks at all of them, such as `moduleIndex`, or searches a package that no import of the file leads to | The text of every file is the same                                                                                                                                                                                                                                                                                                                                                                  |

**A file whose expansion reads something that has no entry isn't kept.** `const BUILT = comptime(() => new Date().toISOString())` has another value each time, so its file is expanded on every run. During one run the result stays in memory until the file or something it rests on changes, so that Vite's browser and server builds get the same value. The same goes for `Math.random()` and for anything else that `comptime` can reach and the record can't describe. `comptime` notices because its sandbox has its own `Date` and `Math`. Only a read of the current time counts: a file with `new Date("2020-01-01")` is kept. This holds for the cache on disk and for webpack's own.

The other files of the project are still kept, but expanding one file needs the whole program. An edit to one file that few others import is the same case: for `fp`, 881 ms instead of 2397, where an unchanged project takes 149 instead of 1906.

- **One list covers all installed packages**: those that only packages import, patches made with `pnpm patch`, and a macro package's dependencies. The price is that installing anything empties the cache once.
- **`watch` keeps its finer test.** It has the program, so it compares what a file declares instead of its hash, and an edit inside a function doesn't reach the files that import it.
- **The key** has what applies to every file: typesugar's version, the format's version, the compiler options, the checker, the whole typesugar config, every `TYPESUGAR_*` variable, the platform, the versions of Node and TypeScript, the time zone and the locale. A change to any setting expands every file again, also those that don't read it. Recording each setting where it is read would save that, but a read that somebody forgets to record would give an old result, and settings rarely change.
- **Diagnostics** are stored with their severity, as today. A release that changes a severity also changes the version, so an old one isn't shown.

The rule holds only for what typesugar sees. Two gaps remain, and the [guide](../docs/PERFORMANCE.md#what-the-cache-cant-see) names them:

- **A macro that reads the world with its own code**, and not through `ctx` or `comptime`. A macro whose `expand` calls `Date.now()` or its own `fs.readFileSync` runs as ordinary code in the same process, so typesugar can't tell its read from one of TypeScript's own. `ctx.addDependency(file)` records a file, and `ctx.doNotCache("the time")` keeps the calling file out of the cache.
- **A file in `node_modules` changed after the install**, by hand or by `patch-package`. The package manager's list stays the same. Hashing every installed file would cost more than the cache saves.

For both, delete the cache. In a checkout of typesugar, a rebuilt compiler has the version it had, so there the key also has the size and time of its built files.

### 3. In memory: a rule for new caches only

A new cache is a `WeakMap` from the program, then from a declaration's symbol or node (CLAUDE.md's rule already), and its pull request says what it saves on a program that uses it. The script here measures that.

Converting the ones there are to one form would touch about 70 files and make nothing faster.

### 4. TypeScript 7.1

A 7.1 snapshot takes the place of the program: its answers live as long as it does. An edit starts with none, and PEP-072 found that this makes some edits slower than they are on TypeScript 6. Carrying answers over is PEP-072's Wave 4. The record above doesn't make that safe, because an answer can depend on files that no expansion names.

## Plan

| Wave                           | Size | Work                                                                                                                                                                                                                                                                                                                                                | Stop if                                                                                                              |
| ------------------------------ | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| **1. Remove**                  | S    | The macro cache with `cacheable`, `cacheDir`, `ctx.expansionCache` and its exports; the derive cache's disk level; the unused layer and helpers. The docs that describe them. `typesugar fix` for the deleted options. CLAUDE.md's entry for `transformer.ts`, and part of the one for `auto-derive.ts`, which allow code to be parsed from strings | A package on npm sets `cacheable: true` and measures a gain                                                          |
| **2. The record**              | M    | The new kinds, and one function that checks a record. Files that read the clock, random numbers or the like aren't kept on disk, and are marked not cacheable in the webpack loader, with a test for each. One run has one value. The sixteen cases above as tests, those with packages by a real install and `pnpm patch`                          | Checking the record makes an unchanged `fp` take more than twice its 149 ms. It takes 141 (132 to 148 in three runs) |
| **3. `run` caches by default** | S    | `typesugar run` uses the cache, and `--no-cache` turns it off. What a default needs: runs at the same time share the folder, git and npm leave it out, entries unused for 30 days go, and a rebuilt typesugar in a checkout counts as another version. The guide says how to restore the cache in CI                                                | Anyone reports an old result from the cache                                                                          |

## Decisions

| Question                                                                       | Decision                                                        | Example                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D1.** Remove `cacheable`, `cacheDir` and `MacroExpansionCache` from the API? | Yes. `typesugar fix` deletes the lines                          | `defineExpressionMacro({ name: "sql", cacheable: false, … })` becomes a type error. `false` is the likelier one to meet: it is in more than 30 of our own macros, which authors copy. It never changed anything                                                                                                         |
| **D2.** What does a cached file do with the time?                              | A file that reads it, or anything else unrecordable, isn't kept | `const BUILT = comptime(() => new Date().toISOString())` is the time of this run, with the cache as without it                                                                                                                                                                                                          |
| **D3.** Does `typesugar run` use the cache without being asked?                | Yes, in CI as elsewhere; `--no-cache` turns it off              | A small script takes 0.3 s the second time instead of 0.8 s. In CI the cache does nothing unless a step restores it. The expanded files, with any value that `comptime` read into them, stay in `.typesugar-cache`, so a job that reads a secret in `comptime` must not save it ([guide](../docs/PERFORMANCE.md#in-ci)) |
| **D4.** Do `check`, `build` and `watch` stay without a disk cache?             | Yes                                                             | `typesugar check` twice in a row does the same work twice. Most of it is TypeScript's own, which this cache can't save                                                                                                                                                                                                  |
