---
"@typesugar/core": minor
"@typesugar/transformer": minor
"@typesugar/transformer-core": minor
---

**A ts-patched `tsc` and `tspc` read typesugar's JSDoc tags.** The `tsc` command skips most JSDoc comments, so `/** @derive(Eq) */`, `@extension` and `@opaque` did nothing there without a message, and an instance with `@impl` was not found. The transformer now asks ts-patch to have all JSDoc read, also with `--watch` and `-b`.

**TS9709** is an error where `tsc` has read the files before that: in a `--watch` that was running when you added the plugin to `tsconfig.json`, and with `tsc -b` when a project without the plugin is built first. Start the watch again, or add the plugin to every project. If the project has a `.tsbuildinfo` file, then also build once with `tspc -b --force`, or delete the file.

ts-patch 3.3.0 is the oldest version that can patch TypeScript 6.

**After you upgrade, build once with `tspc -b --force`, or delete the `.tsbuildinfo` files**, if you build with `tspc` and `-b`, `incremental` or `composite`. TypeScript doesn't build a project again whose files are the same, so its output stays without the derives and instances that it lacked.
