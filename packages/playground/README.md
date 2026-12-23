# @typesugar/playground

> 📖 **Full documentation:** [Interactive Playground](https://typesugar.org/playground). The microsite is the canonical reference; this README is a quickstart.

Bundles the runtime code of the `@typesugar/*` packages into one browser script,
`dist/runtime.global.js`. Nothing loads the script yet.

The [playground](https://typesugar.org/playground) doesn't use this package. Its page is
[`Playground.vue`](../../docs/.vitepress/components/Playground.vue), and the server compiles
and type-checks the code ([`api/compile.ts`](../../api/compile.ts), [`api/ls.ts`](../../api/ls.ts)).

This package is private: it is not published to npm.

## Contents

| Path                            | What it is                                                                    |
| ------------------------------- | ----------------------------------------------------------------------------- |
| `src/runtime-entry.ts`          | The packages in the browser script, by import name                            |
| `src/browser-shims/`            | Stand-ins for the Node.js modules those packages import                       |
| `src/esbuild-ts-stub-plugin.ts` | Replaces TypeScript in the script, so macros don't expand there               |
| `src/index.ts`, `src/cache.ts`  | `transform(code, options?)`: the transformer without a file system, for tests |

## License

MIT
