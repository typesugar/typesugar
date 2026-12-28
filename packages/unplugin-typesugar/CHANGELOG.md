# unplugin-typesugar

## 0.6.0

### Minor Changes

- abe0381: The cache of expanded files (`diskCache`, `typesugar run`) notices every change that a file's expansion rested on. It used to give old output after, among others: another value of an environment variable that `comptime` or `cfg()` reads, an edit to the typesugar config, a new file that adds to a global type, a rebuilt macro of a linked package, `pnpm patch`, and an update of a package that only another package imports.

  A file whose macros read the clock or a random number is expanded on every run, because its result can't be compared: `comptime(() => new Date().toISOString())` is now the time of this run. During one run it keeps one value. webpack and Rspack don't keep such a file in their own caches.

  New for macro authors: `ctx.doNotCache("the time")` says the same for a macro that reads such a value with its own code. `ctx.addDependency` is still the way to report a file.

  `docs/PERFORMANCE.md` names the two kinds of change that can't be noticed: what a macro reads with its own code without saying so, and a file in `node_modules` that was edited after the install.

  A `TransformCacheEntry` of `@typesugar/transformer` is now `{ result, record }`: its `contentHash` and `dependencies` are in the record.

- 09dfd19: In a project on TypeScript 7.1 or later, the project's own TypeScript checks the expanded code and writes the JavaScript and `.d.ts` files, for `typesugar check`, `build` and `watch`, for `emitDeclarations()`, and for the bundler plugin's `strict` check. Macros still run on typesugar's TypeScript 6.

  There, these always make the check that `--check=expanded` makes: errors that only the source as written has are no longer hidden by rules, and errors in the expansion that the default check missed are reported. Projects on TypeScript 6 or 7.0 are checked as before. A file with no macro can now use syntax TypeScript 6 doesn't know, such as `import source`.

  The expanded check also reports an import that leads nowhere when a macro removed the import from its output.

- 716f13c: **A derive uses the instance in scope for a field that is a primitive, a literal, an enum, a brand, an array or a tuple.** With an `/** @impl */` `Eq<string>` that ignores case, `@derive(Eq)` on `{ name: string }` ignores case too, and so do the elements of a `string[]`. It used to write `a.name === b.name`, whatever was in scope. This goes for every typeclass:
  - **With a `Json<string>` of your own, a derived `Json` writes other JSON than before.** What an earlier version stored may not be read back.
  - The warning TS9054 names each type whose code changes. It goes in a later release, so don't skip this one when you upgrade.
  - An instance without a tag isn't used for these fields. Without a tagged one, the code is as before.
  - TS9053 warns when the instance came with an import made for something else. `typesugar fix` imports it by name.
  - TS9052 is the error for two instances that fit equally well. A derive used to say that there was none.
  - TS9109 warns when a type derives std's `Eq` and `Hash`, under whatever name the file imports them, and only its `Eq` uses an instance of yours.
  - **An instance has to stand above the first use that runs while the file loads.** With `caseless` below the type, `User.Eq` used at the top level throws "Cannot access 'caseless' before initialization", where it compared in place before. The help of TS9054 says so when the instance stands below the type.
  - `Ord`, `Hash` and `Show` now derive for a literal, a brand and an enum, and for a tuple with an instance of yours. `Ord` and `Show` also derive for arrays that they refused: `readonly string[]`, `(string | null)[]` and arrays of enums.

  These are refused, because the instance was wrong:
  - `@derive` on a type with a built-in underneath, such as `interface Tags extends Set<string>` (TS9106). `Eq` compared the sizes, and `Clone` gave `{}`. Make the set a field.
  - `@derive(Clone)`, `Debug` and `Json` on a generic type (TS9106), as `Eq` mostly was. Declare an instance for one use of it: `derived<Clone<Box<number>>>()`.
  - An `@impl` tag that names another type or typeclass than the constant has (TS9012). It may name a typeclass that the constant's own extends, such as `Eq<Money>` above an `Ord<Money>`.

  These worked, and are refused too. The message of each has the way out:
  - A union such as `Sku | Id` or `Sku | "none"`, with an instance of yours for only one part (TS9106): nothing tells the parts apart when the code runs. Declare an instance for the whole union.
  - A derived `Json` for a `string | number` field, with a `Json<string>` of yours in scope (TS9106). Declare a `Json<string | number>`.
  - A function that `Clone` has no instance for, wherever the derive meets it: in `derived<Clone<T>>()` (TS9107), in `summon<Clone<T>>()` (TS9001) and in a member of a union with `@derive(Clone)` (TS9106). The copy shared the function with the original, without a message. Only `@derive` on an interface or a class refused it. To share it, say so: `/** @impl */ const cloneRun: Clone<() => void> = { clone: (f) => f };`.
  - `/** @impl Money */` above a constant of type `Eq<Money>`, and a note of one word, such as `/** @impl caseless */` (TS9012). Write `/** @impl */`.
  - `/** @impl Eq<Money> */` above a constant whose type is only assignable, such as `Eq<Readonly<Money>>` or `Eq<{ cents: number }>` (TS9012). Correct the annotation.

  Also fixed:
  - A field whose instance has a name that the derived code uses itself, such as `const a`, is TS9106. The code called the wrong `a` and threw.
  - A derived `Eq` compares the holes of an array: `[, 1]` and `[0, 1]` were equal.
  - A derive or an `@impl` on a type in a function writes no `namespace` there, which `check --strict` refused.
  - `derived<…>()` writes an `/** @impl */` tag in the output and the `.d.ts`.
  - TS9013 warns when a build's `removeComments` drops the tags from its `.d.ts` files. Projects that install the package need them.

- 93ecfd1: A macro used where it isn't expanded is an error, TS9236: `const now = comptime`, `parse(is<User>, data)`, `{ is }`, `const { is } = T`, a call through two namespaces (`P.T.comptime(…)`) and a template's tag through one (`` T.regex`…` ``). These compiled, and threw or did nothing when the program ran. Write the call instead, `parse(is<User>(), data)`. For another name rename the import, and to offer a macro from a file of your own write `export { is } from "@typesugar/validate"`. Macros whose function does its job at run time too, such as `pipe`, can still be passed on.

  New for macro authors: `mustExpand: true` says that a macro's function throws, does nothing, or does only a part of the job when it runs. Without it nothing changes for your macro.

  A decorator through a namespace works where a constant holds the namespace (`const N = T`), and `@T.derive(Eq)` also where another file passes it on, with `export * as T from "typesugar"`. They did nothing.

  A function that a file exports under a macro's name (`export { parse as is } from "@typesugar/validate"`) is no longer taken for that macro.

  `extend(x).m()` where `x` may be missing and has an `m` itself says to write `x?.m()`, or `m(x)` for a function `m`. It said that no extension `m` takes the value, also where one does.

  A method that a type only has by a pattern of names (``{ [k: `on${string}`]: () => void }``) counts as the value's own where an extension of that name is imported and typesugar can't be sure of the value's type.

- 7c321b9: A call that isn't specialized (TS9602) is information now, not a warning. The code is right and there is usually nothing to change, so `build`, `check`, `run`, `watch`, the bundler plugins, `node --import typesugar/register` and `tsc` with ts-patch don't report it. `typesugar expand` prints it, and the editor shows it as a hint at the call. If `tsc` with ts-patch failed only because of TS9602, it passes now.
  - It isn't reported for a parameter that takes no instance, such as in `console.log(ordNumber)` or `Object.hasOwn(fields, key)`.
  - `// @no-specialize-warn` is removed. There is no warning to turn off, and one left in your code does nothing. `// @no-specialize` works as before.
  - The rule is for every diagnostic of severity `info`, a macro's own too: `expand` and the editor show it, and a build doesn't. It was reported as a warning.
  - For code that uses the API: `severity` of a `TransformDiagnostic` can be `"info"`, `onDiagnostic` isn't called for information, and `createMacroTestContext`'s `warnings` don't include it.

### Patch Changes

- 94b44fd: The expanded code keeps the parentheses it needs when a call is replaced by the body of an inlined function:
  - Under `as` and `satisfies`. `f(a, b) as T`, where `f` is inlined to `a ?? b`, was printed as `a ?? b as T`, which
    asserts `b` alone: a wrong error, or, in `if (f(a, b) as number > 9)`, a wrong program from `typesugar run`, a bundler
    plugin or TypeScript 7.1.
  - Around a `<` with a `>` after it in a list of arguments or elements. `g(less(n, m), greater(m, (n + 1) * 2))` was printed as
    `g(n < m, m > (n + 1) * 2)`, which reads as a call with type arguments.
    A bundler that parses the JavaScript as TypeScript, such as esbuild and Vite, read `g((a < b) as boolean, c > (d))` that way
    too, also as you wrote it.
  - Around a unary operator left of `**` or after a `-`, also under an assertion (`-(negate(n) as number)`), and an `in` at
    the start of a `for` header. Here TypeScript 6's JavaScript had the fault too.

- 4660256: Vite's dev server, `vite build --watch` and Rollup's watch transform a file again when an edit of another file's imports changes its output. A call of an `@opaque` type's method can take the import of its function from what another file imports; the old import was kept until the calling file itself was edited. In a watch build, so does a file, at the next rebuild, whose types come from a package that was installed or removed since. Vite's dev server sends a hot update for an edit where it loaded the page again before, if no file that imports the edited one changes its output. From Vite 6, it also transforms a file again when a file that its macros rest on is deleted.

  For macro authors, `recordProjectRead("imports")` in `@typesugar/core` says that an expansion rests on which files the project has and on what they import from packages and declaration files, and on nothing else in them.

- Updated dependencies [abe0381]
- Updated dependencies [24501d1]
- Updated dependencies [09dfd19]
- Updated dependencies [71fb846]
- Updated dependencies [33557f9]
- Updated dependencies [044ed5c]
- Updated dependencies [643ed99]
- Updated dependencies [34976a2]
- Updated dependencies [97431a6]
- Updated dependencies [660dbac]
- Updated dependencies [6c9cd59]
- Updated dependencies [296e9d4]
- Updated dependencies [1709379]
- Updated dependencies [43bbf0d]
- Updated dependencies [716f13c]
- Updated dependencies [7a99794]
- Updated dependencies [b6373a1]
- Updated dependencies [3d59791]
- Updated dependencies [0d73ec4]
- Updated dependencies [8663db1]
- Updated dependencies [a213a95]
- Updated dependencies [dd963aa]
- Updated dependencies [7a99794]
- Updated dependencies [4ecb6ed]
- Updated dependencies [5f68c3a]
- Updated dependencies [7038d55]
- Updated dependencies [6e4e51d]
- Updated dependencies [5258306]
- Updated dependencies [5648e7a]
- Updated dependencies [643ed99]
- Updated dependencies [396ed76]
- Updated dependencies [58290bb]
- Updated dependencies [44d10ad]
- Updated dependencies [51a402e]
- Updated dependencies [ed0eab2]
- Updated dependencies [21a5737]
- Updated dependencies [93ecfd1]
- Updated dependencies [8bc6964]
- Updated dependencies [c5d59a0]
- Updated dependencies [f203f40]
- Updated dependencies [a823361]
- Updated dependencies [25c9044]
- Updated dependencies [0ec06cf]
- Updated dependencies [480a070]
- Updated dependencies [916080b]
- Updated dependencies [1efecb3]
- Updated dependencies [e5761c2]
- Updated dependencies [c4cedd3]
- Updated dependencies [8b0ab20]
- Updated dependencies [0adc945]
- Updated dependencies [ab0188c]
- Updated dependencies [3e9bd73]
- Updated dependencies [df37fd6]
- Updated dependencies [94b44fd]
- Updated dependencies [ca30704]
- Updated dependencies [077a996]
- Updated dependencies [8e7c413]
- Updated dependencies [ba35b8b]
- Updated dependencies [9a41cfd]
- Updated dependencies [a99f320]
- Updated dependencies [d6bb5ef]
- Updated dependencies [db1e227]
- Updated dependencies [38e448b]
- Updated dependencies [be44101]
- Updated dependencies [7c321b9]
- Updated dependencies [210ad31]
- Updated dependencies [2af964c]
- Updated dependencies [ab9df75]
- Updated dependencies [d936116]
- Updated dependencies [4660256]
- Updated dependencies [c629d19]
- Updated dependencies [753858b]
  - @typesugar/core@0.6.0
  - @typesugar/transformer@0.6.0

## 0.5.0

### Minor Changes

- 012d3b6: **Breaking:** the bundler plugins transform more files and look for the tsconfig in a different place.
  - **`.mts`, `.cts`, `.mjs` and `.cjs` files are transformed by default.** A macro in a `.mts` or `.cts` file stayed in the output with no message. As with `.js`, macros in `.mjs` and `.cjs` files need `allowJs` in the tsconfig. To keep the old default, pass `include: /\.[jt]sx?$/`.
  - **The project root is esbuild's `absWorkingDir`, or webpack's or Rspack's `context`,** instead of the process's working directory. The tsconfig search starts there, and a relative `tsconfig` option and relative `include` and `exclude` globs resolve against it. If your tsconfig is somewhere else, pass its absolute path as `tsconfig`.
  - **esbuild:** builds with different working directories can't share one plugin object. Call `typesugar()` once for each build.
  - Relative globs also match when the project root is a symlink.

- 5734077: **Breaking:** typesugar brings its own TypeScript 6, and no longer supports TypeScript 5.9.
  - **No package has a `typescript` peer dependency.** `@typesugar/core` depends on TypeScript 6, and the other packages get core's through the new `@typesugar/typescript`. So your project's `typescript` no longer decides what typesugar checks and expands with.
  - **The editor, `tspc` and ts-loader must run TypeScript 6.** typesugar works inside the TypeScript they run. On another version it stops, with a message that says to run `npm install --save-dev typescript@6`. 5.9 would have been read wrongly: 6.0 renumbered the compiler's type flags.
  - **A project on 5.9 is now checked as TypeScript 6 checks it.** 6.0 changed some defaults: `strict` is on, and `types` is empty, so list the `@types` packages you need (`"types": ["node"]`).
  - `typesugar doctor` warns when the project's TypeScript isn't 6, and no longer fails when there is none.
  - `assertSupportedTypeScript` and `getUnsupportedTypeScriptReason` take a second argument, the name of the program whose TypeScript they are given.
  - `typesugar create` makes a macro package that builds with TypeScript 6, and a library without a `typescript` peer.

### Patch Changes

- 6fc82a4: Bundler plugin fixes:
  - **esbuild and `tsup --watch`:** a rebuild expands macros again after an edit to a file that is bundled and that a macro reads types from. It kept the first build's expansion.
  - **Vite:** `./user.ts?raw`, `?url` and `?worker` imports no longer replace the source of `user.ts` for other files' macros.
  - **Rollup:** TypeScript files without a macro are compiled too, so the plugin works without another TypeScript plugin. Plugins listed after it still receive those files as TypeScript.
  - **Config edits:** a change to the tsconfig, a config it extends or the typesugar config file takes effect on the next rebuild. A rebuild with a broken config fails, and the one after it is fixed works. With `diskCache` on, clear the cache after an edit to the typesugar config.
  - **Errors:** esbuild gets each macro error with its position. webpack reports a macro error once, and its warnings name the line. Under Rollup, `strict` no longer adds type errors to a build that has already failed.
  - **webpack's filesystem cache** is discarded when the plugin options change.
  - **`withTypesugar`:** declarations leave out files that a `!` entry excludes, directories included, and use the plugin options' `tsconfig`. It takes an array of configs, and each config has its own declarations directory.

- 3e35deb: `typesugar build --cache` no longer writes a cache. It never read what it wrote, so it only cost time. The option still works for `typesugar run`, where a second run skips the transform, and the bundler plugins have `diskCache`. On `build`, `check` and `watch` it does nothing and says so.

  With `strict: "incremental"`, the bundler plugins now check every file again after an installed package was updated, also one that only another package imports. Until now, files that weren't edited kept their last result, so a build could pass over errors from the new types.

- 60feef5: `typesugar build` and `check` now handle these files as `watch` and the bundler plugins do, instead of reporting errors in correct code:
  - A file with `F<A>` on a type parameter that only an import reaches (`tsconfig.json` often lists the entry alone).
  - A file with an import below a labeled block in a template (`${seq: { … } yield: { … }}`). The import of the label itself still has to come first.

  `F<A>` below such a block is now rewritten too, also by `watch` and the bundler plugins, and so is `F<A>` in `.mts` and `.cts` files, by `typesugar preprocess` too. In a file without imports, `#!` and `// @ts-nocheck` stay above the import of `Kind` that typesugar adds.

  `build`, `check` and `watch` report errors in a file with `F<A>` at the right line. Until now each was one line too low when typesugar added an import of `Kind` to the file. `--json` was right, and so was `--strict` except about declaration files.

  `build` and `check` name a label that a file uses in expression position but doesn't import (TS9224), as the bundler plugins do. The fix that `--json` offers, and `typesugar fix` applies, adds the import after the file's last one.

  `typesugar run` can load `.mts` and `.cts` files with macros, and `typesugar expand --ast` shows a labeled block in expression position as it is compiled.

- 7baf1dc: An error in a declaration whose value is a labeled block (`const names: string[] = seq: { … }`), or in `if (…) return seq: { … }`, is reported where it is. With a block of more than one line it was reported below: `check --strict` and the bundler plugins' `strict` put it on the next statement and called a `// @ts-expect-error` above it unused, and `check` and `build` put an unknown name in the type annotation there.
- 3a72f2b: In a project without `strictNullChecks`, a method call on a variable that starts as `null` or `undefined` (`let worker = null; worker.postMessage(m)`) is no longer an error. typesugar took the variable to be `null` for good and said the call would fail at run time.
- 5a81048: An incremental check no longer reads and hashes a file that macros read once per source that uses it. It checks the file's size and times, and reads it again only when they changed.

  In the editor, a script that a macro read now counts as changed when its unsaved text changes too, not only once it is saved. In webpack and Rspack, a file that a macro looked for and didn't find is watched as a missing dependency.

- 90ae0bb: The bundler plugins' `strict` check now covers the files of your project that only an import reaches. When `tsconfig.json` listed the entry alone, `strict: true` checked the imported files without expanding their macros, so correct code failed the build, and `strict: "incremental"` didn't report their errors at all. An error that `strict: "incremental"` missed this way can now fail your build.

  `strict: "incremental"` also sees an edit to an imported `.d.ts` or JSON file, and a file that is deleted or created. Until now, creating a file after importing it left a false "Cannot find module" error. When the import goes through `paths`, a rebuild in watch mode or from the disk cache now sees such a file too, also without `strict`.

- 2401fc5: With Vitest 5, tests no longer run on old expansions. Vitest keeps transformed files on disk and looks only at a file's own text, so after a field was added to a type in one file, a `derived<Eq<T>>()` in another still compared the old fields. A change of a `TYPESUGAR_*` variable had no effect either. The plugin now keeps the files it transforms out of that cache. The Vitest guide lists two setups that need `fsModuleCache: false`.
- Updated dependencies [31771c6]
- Updated dependencies [7f0d81f]
- Updated dependencies [4e23e7d]
- Updated dependencies [3e35deb]
- Updated dependencies [1bac2a0]
- Updated dependencies [d4037ca]
- Updated dependencies [937e307]
- Updated dependencies [7d789bb]
- Updated dependencies [60feef5]
- Updated dependencies [cbf9846]
- Updated dependencies [e256d1b]
- Updated dependencies [4d317ae]
- Updated dependencies [c27d39e]
- Updated dependencies [8d098ba]
- Updated dependencies [50b73b0]
- Updated dependencies [7112bd6]
- Updated dependencies [a2d56e4]
- Updated dependencies [e3736dc]
- Updated dependencies [1da235f]
- Updated dependencies [72b0ff3]
- Updated dependencies [a2919d8]
- Updated dependencies [c3d6fd4]
- Updated dependencies [890e508]
- Updated dependencies [6d15cb8]
- Updated dependencies [ec95ba9]
- Updated dependencies [4c79686]
- Updated dependencies [d4200c6]
- Updated dependencies [9160714]
- Updated dependencies [d6a7b0b]
- Updated dependencies [46cb2c3]
- Updated dependencies [96ae2ca]
- Updated dependencies [5e8f935]
- Updated dependencies [c31f745]
- Updated dependencies [13a3309]
- Updated dependencies [84396d3]
- Updated dependencies [8392a4d]
- Updated dependencies [9259ad5]
- Updated dependencies [0881a6e]
- Updated dependencies [07bae76]
- Updated dependencies [3ca6158]
- Updated dependencies [7baf1dc]
- Updated dependencies [79b923d]
- Updated dependencies [1170b92]
- Updated dependencies [dcba9d5]
- Updated dependencies [fbebeac]
- Updated dependencies [4a5ca7f]
- Updated dependencies [ff6697f]
- Updated dependencies [981455c]
- Updated dependencies [67f2aa3]
- Updated dependencies [b3bc52c]
- Updated dependencies [7d66167]
- Updated dependencies [ed512e9]
- Updated dependencies [3a72f2b]
- Updated dependencies [fa0552e]
- Updated dependencies [ac08e38]
- Updated dependencies [5734077]
- Updated dependencies [ad6f75f]
- Updated dependencies [dce3090]
- Updated dependencies [607bec7]
- Updated dependencies [2d8a801]
- Updated dependencies [733ea6b]
- Updated dependencies [734151c]
- Updated dependencies [9a56cad]
- Updated dependencies [5a81048]
- Updated dependencies [f4740f7]
- Updated dependencies [9410050]
- Updated dependencies [d058060]
- Updated dependencies [890c909]
- Updated dependencies [90ae0bb]
- Updated dependencies [9053698]
- Updated dependencies [2329b8f]
- Updated dependencies [8c8a3b6]
- Updated dependencies [23e2753]
- Updated dependencies [d1efc98]
- Updated dependencies [ac73e75]
  - @typesugar/transformer@0.5.0
  - @typesugar/core@0.5.0

## 0.4.0

### Minor Changes

- bb98960: `import "typesugar/required";` makes a file fail to bundle or load if the transformer didn't process it. The transformer removes the import; the module has types and no JavaScript, so a bundler or Node that meets it can't resolve it and names the file (at run time, if the bundler leaves `typesugar` external). `@typesugar/core/required` is the same guard for a project without the umbrella package.

  The builds, the bundler plugins, the Node loader and the editor warn (TS9705) about a file that uses typesugar, has no guard, and loads no other guarded source file of the project. Set `requiredGuard: "off"` in `typesugar.config.ts` to turn the warning off. A ts-patched `tsc` prints the warning without changing its exit code. `typesugar init` and the project templates write the guard.

### Patch Changes

- Updated dependencies [9d33acf]
- Updated dependencies [aec0c18]
- Updated dependencies [bb98960]
- Updated dependencies [7d016b3]
  - @typesugar/transformer@0.4.0
  - @typesugar/core@0.4.0

## 0.3.0

### Minor Changes

- e91b2d9: **Breaking:** every package now requires Node `>=22.12` (was `>=20`). Loading `typesugar.config.*` already needed `process.getBuiltinModule` (Node 20.16+), and CI only tests Node 22. Decided in PEP-060 D10.

### Patch Changes

- Updated dependencies [1818b10]
- Updated dependencies [5be714d]
- Updated dependencies [12e2681]
- Updated dependencies [fd99d44]
- Updated dependencies [b722c99]
- Updated dependencies [e91b2d9]
- Updated dependencies [56218cb]
- Updated dependencies [fbd2c2e]
- Updated dependencies [7b0d998]
- Updated dependencies [11bee67]
- Updated dependencies [b91b946]
  - @typesugar/transformer@0.3.0
  - @typesugar/core@0.3.0

## 0.2.0

### Minor Changes

- 8b6ed1a: `withTypesugar()` for tsup (`unplugin-typesugar/tsup`, also `typesugar/tsup`):
  wraps a tsup config, adds typesugar's esbuild plugin, and makes `dts: true`
  work on macro code. tsup's own `dts` step type-checks the unexpanded source,
  so a fluent `match()` with binding patterns failed it with TS2304. The helper
  emits the declarations from the expanded program into `.tsup/typesugar-dts/`
  and points tsup's `dts` step at them, so tsup still bundles and names them
  (`index.d.ts`, `index.d.cts`). In watch mode they are re-emitted after each
  rebuild. `emitDeclarations()` now also returns `declarationsBySource`.

### Patch Changes

- f905fba: A macro error reported by the Node loader (`node --import typesugar/register`) or a bundler plugin
  reads `file:line:col: [typesugar] [TS9209] ...`, not `[typesugar] [typesugar] [TS9209] ...`.
- b6a5211: PEP-047: Remove the `@typesugar/preprocessor` package

  The lexical preprocessor is gone. HKT type-syntax (`F<A>` → `Kind<F, A>`) is now
  handled solely by the AST-based rewriter in `@typesugar/transformer`
  (`rewriteHKTTypeReferences`), which the type-checker path already used.
  - **`@typesugar/playground`** (breaking): the `preprocess` / `preprocessOnly` /
    `preprocessCode` exports were removed. Use `transform()` — macro expansion runs
    the HKT rewrite internally.
  - **`@typesugar/transformer`**: CLI build/run/preprocess now call the AST
    rewriter; `RawSourceMap` is imported from `@typesugar/core`.
  - **`@typesugar/eslint-plugin`**: the processor uses the AST rewriter instead of
    the preprocessor.
  - **`@typesugar/lsp-server`, `unplugin-typesugar`**: dropped the unused
    `@typesugar/preprocessor` dependency.
  - **Behavior drop:** the preprocessor's `Kind<TypeF, A>` → concrete `Type<A>`
    resolution is removed (it was unused on the `.ts` path); `Kind<…>` relies on
    the `Kind` type's own instantiation, as the type-checker path already did.

- ab72bde: PEP-058 Wave 1: declare `engines.node >=20` on all published packages and enable npm provenance attestations in the release pipeline.
- 93ea406: PEP-060 item 1: support TypeScript 6, reject TypeScript 7 with one clear error
  - **Peer range is now `typescript >=5.9.0 <7.0.0`** on every package (was
    `>=5.0.0 <6.0.0`). TypeScript 6.0.x still has the JavaScript compiler API typesugar
    is built on; TypeScript 7 (`typescript@latest` since 7.0) does not. The floor
    moved up from 5.0 because older releases were measured to break: before 5.5,
    Node's ESM loader sees none of TypeScript's named exports, so the CLI and the
    Vite plugin crash on their first `ts.*` access (5.0–5.3 also lack
    `checker.isTypeAssignableTo` and other APIs typesugar calls); 5.5–5.8 lack
    `checker.getNonPrimitiveType()`, so `@impl X<object>` instances never resolve.
    5.9.3 and 6.0.3 build, type-check and pass the core, transformer-core, macros,
    transformer, std and fp suites. The `library` and `macro-plugin` templates that
    `typesugar create` copies peer the same range, and all three templates now
    install `typescript ^5.9.3`.
  - **`typescript` is now an optional peer** of the packages whose runtime `.` entry
    never loads it: codec, collections, contracts, erased, fp, fusion, mapper, parser,
    strings, testing, units, validate and the `typesugar` umbrella. Their `./macros`
    entries still need TypeScript at build time. `check:runtime-purity` now fails if a
    package with an optional peer loads `typescript` from its `.` entry, directly or
    through a dependency.
  - **TypeScript version guard.** `@typesugar/core` exports `assertSupportedTypeScript`,
    `getUnsupportedTypeScriptReason`, `UnsupportedTypeScriptError`,
    `SUPPORTED_TYPESCRIPT_RANGE` and `TYPESCRIPT_SUPPORT_URL`. `@typesugar/macros` runs
    it first thing at load, and the transformer (pipeline, ts-patch factory, and the
    language-service plugin, which checks tsserver's own TypeScript), `transformCode`,
    unplugin, the LSP server and the ESLint processors call it before their first
    compiler-API access. On TypeScript 7 they all stop with
    `[typesugar] TypeScript 7.0.2 is not supported: TypeScript 7 removed the JavaScript
compiler API that typesugar's transformer needs. Install typescript@6 (or 5.9+) as a
devDependency for typesugar (npm i -D typescript@6); see
https://typesugar.org/getting-started/troubleshooting#typescript-7` instead of an
    opaque `Cannot read properties of undefined (reading 'ES2022')`. TypeScript older
    than 5.9, or a module missing `ts.factory` / `ts.createProgram`, is rejected the
    same way.

- f6120d2: The bundler subpaths (`unplugin-typesugar/vite`, `/webpack`, `/esbuild`, `/rollup`, `/rolldown`, `/tsup`) now have types under `moduleResolution: node10`, which ignores `exports` (it is still the default with `module: commonjs`). A config file importing one failed to type-check with TS2307 in such a project; `typesVersions` now maps each subpath to its declarations.
- 932d6e5: The bundler plugins build one TypeScript Program per build instead of one per module. The
  transform hook invalidated every module the first time it saw it, even when the bundler handed it
  the code that is on disk (what the Program was built from), so each module rebuilt the Program.
  On neverthrow (5 modules) that was 5 Programs per Rollup build. A module whose first code differs
  from disk (another plugin rewrote it) is still invalidated.
- 5566a2a: The bundler plugin keeps a TypeScript Program for each build that hands it different code for the same file, instead of one Program that switched between them. tsdown runs its ESM and CJS builds through one plugin instance, and with `dts: { emitDtsOnly: true }` one build gets each file's source and the other a stub (`export {}`). When the two builds' transforms interleaved, each switch rebuilt the Program, and in between a file's expansion saw the other build's stubs instead of what it imports. A switch no longer rebuilds, and each build's files expand against that build's own code.
- eb06105: Add the `unplugin-typesugar/rolldown` entry point, for Rolldown and tsdown builds. The plugin already handled Rolldown internally, but the package published no subpath for it, so tsdown configs had to reach for `unplugin.rolldown` from the package root.
- 535daf6: The bundler plugin skips declaration files (`.d.ts`, `.d.mts`, `.d.cts`), which hold no code for a macro to expand. tsdown's declaration plugin hands the bundler a generated `.d.ts` per source file; none is on disk or in the Program, so each one rebuilt the Program. On dinero.js (136 files, five output configs) this was most of the remaining build overhead.
- Updated dependencies [e92220f]
- Updated dependencies [612112b]
- Updated dependencies [de93aa3]
- Updated dependencies [e3065ec]
- Updated dependencies [2d2ff92]
- Updated dependencies [a80b382]
- Updated dependencies [4d4ce68]
- Updated dependencies [b98f015]
- Updated dependencies [f8dcade]
- Updated dependencies [3709f72]
- Updated dependencies [2543157]
- Updated dependencies [2f43c28]
- Updated dependencies [c5ebf64]
- Updated dependencies [d79d995]
- Updated dependencies [0b5bcf8]
- Updated dependencies [a070a0c]
- Updated dependencies [01a547c]
- Updated dependencies [291dc90]
- Updated dependencies [d3243f9]
- Updated dependencies [2694138]
- Updated dependencies [3ae83a6]
- Updated dependencies [4504b87]
- Updated dependencies [d8d3736]
- Updated dependencies [7d84596]
- Updated dependencies [abb063e]
- Updated dependencies [ce9fd6d]
- Updated dependencies [f415cc2]
- Updated dependencies [3460709]
- Updated dependencies [aa8c52f]
- Updated dependencies [80b45c7]
- Updated dependencies [86e239b]
- Updated dependencies [810833a]
- Updated dependencies [0435dc6]
- Updated dependencies [3da95a9]
- Updated dependencies [413f98f]
- Updated dependencies [8b4060d]
- Updated dependencies [a6584d7]
- Updated dependencies [c9a1e3e]
- Updated dependencies [810c4d8]
- Updated dependencies [bb1720e]
- Updated dependencies [9dcc681]
- Updated dependencies [4b0d84d]
- Updated dependencies [977888e]
- Updated dependencies [283fe78]
- Updated dependencies [3ae83a6]
- Updated dependencies [eb6e5a8]
- Updated dependencies [34bdce1]
- Updated dependencies [6322cde]
- Updated dependencies [f905fba]
- Updated dependencies [0780883]
- Updated dependencies [914817e]
- Updated dependencies [2252df8]
- Updated dependencies [851809b]
- Updated dependencies [8b0526f]
- Updated dependencies [b676bbc]
- Updated dependencies [6f70351]
- Updated dependencies [111b43d]
- Updated dependencies [dade880]
- Updated dependencies [a591082]
- Updated dependencies [2b2fda8]
- Updated dependencies [4f6ad83]
- Updated dependencies [b6a5211]
- Updated dependencies [d8f810b]
- Updated dependencies [63bf193]
- Updated dependencies [98adbea]
- Updated dependencies [563e46b]
- Updated dependencies [e274769]
- Updated dependencies [053978c]
- Updated dependencies [8aaf40f]
- Updated dependencies [855eb1f]
- Updated dependencies [c56886c]
- Updated dependencies [ab72bde]
- Updated dependencies [4b78011]
- Updated dependencies [a252187]
- Updated dependencies [076e677]
- Updated dependencies [33fee99]
- Updated dependencies [56e1acf]
- Updated dependencies [8587de8]
- Updated dependencies [93ea406]
- Updated dependencies [a266074]
- Updated dependencies [8acbcc4]
- Updated dependencies [51a72ca]
- Updated dependencies [e365b8d]
- Updated dependencies [e064ef7]
- Updated dependencies [cf7c08b]
- Updated dependencies [652d1c6]
- Updated dependencies [bf451af]
- Updated dependencies [2f1744b]
- Updated dependencies [0464551]
- Updated dependencies [8b6ed1a]
- Updated dependencies [2f89b77]
- Updated dependencies [858a07a]
- Updated dependencies [5214c09]
  - @typesugar/core@0.2.0
  - @typesugar/transformer@0.2.0

## 0.1.1

### Patch Changes

- e2cbd69: Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- First stable patch release. Fixes build crash, LSP server stability, Zed extension, and adds pipeline/position-mapper exports to transformer.
- Updated dependencies [e2cbd69]
- Updated dependencies
  - @typesugar/core@0.1.1
  - @typesugar/transformer@0.1.1
  - @typesugar/preprocessor@0.1.1

## 0.1.1-rc.0

### Patch Changes

- Initial release candidate. Fixes build crash (start < 0), LSP server stability, Zed extension npm integration, and typesugar run/expand improvements.
- Updated dependencies
  - @typesugar/core@0.1.1-rc.0
  - @typesugar/transformer@0.1.1-rc.0
  - @typesugar/preprocessor@0.1.1-rc.0
