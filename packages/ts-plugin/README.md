# @typesugar/ts-plugin

> 📖 **Full documentation:** [Editor Setup](https://typesugar.org/getting-started/editor-setup). The microsite is the canonical reference; this README is a quickstart.

TypeScript Language Service Plugin for typesugar that enables full IDE support including:

- **Type-aware transformation** — Macros, and higher-kinded type references (`F<A>` where `F` is a type parameter, rewritten to `Kind<F, A>`), are transformed before TypeScript processes the code
- **Accurate diagnostics** — Error positions map back to your original source
- **Go-to-definition** — Navigate to original source locations, not transformed code
- **Completions** — IntelliSense works on both original and generated code
- **Hover info** — See type information for original symbols
- **Find references** — Find all references to symbols across transformed code

## Installation and configuration

Most projects don't install this package. List the engine it wraps,
`@typesugar/transformer/language-service`, in `tsconfig.json` and install
`@typesugar/transformer` as a direct devDependency:

```bash
npm install --save-dev @typesugar/transformer
```

```json
{
  "compilerOptions": {
    "plugins": [
      {
        "name": "@typesugar/transformer/language-service",
        "verbose": false
      }
    ]
  }
}
```

`@typesugar/ts-plugin` is the wrapper the VS Code extension bundles and registers under that
name. If a project ends up with both names, the plugin loads once and the second load does nothing.
Listing `@typesugar/ts-plugin` itself in `tsconfig.json` works too, but with the VS Code extension
installed it loads the extension's copy instead of the project's. See [Editor Setup](https://typesugar.org/getting-started/editor-setup) for each editor.

The plugin runs the project's macro packages as you type. Editors other than VS Code load
`tsconfig.json` plugins without asking whether you trust the project; in VS Code, the extension
is off in Restricted Mode. See
[Security](https://typesugar.org/SECURITY#opening-an-untrusted-repository-in-your-editor).

### Options

| Option    | Type      | Default | Description                          |
| --------- | --------- | ------- | ------------------------------------ |
| `verbose` | `boolean` | `false` | Enable verbose logging for debugging |

`verbose` is the only option. Setting the environment variable `TYPESUGAR_VERBOSE=1` for
the TypeScript server has the same effect.

Operator syntax such as `a |> f` or `x :: xs` is not supported: TypeScript has no such
operators, and the plugin does not add them. Use `pipe(a, f)` from `typesugar` instead.

## VS Code Integration

The typesugar VS Code extension uses this plugin. It also provides commands for debugging:

- **typesugar: Show Transformed Source** — View the transformed code in a diff view
- **typesugar: Expand Macro at Cursor**

## Debugging

If you encounter issues:

1. Look at a file that imports typesugar. If this package can't load the engine, it reports
   "typesugar's editor plugin failed to load", with the reason, on that import
2. Enable verbose logging to see plugin activity
3. Use "Show Transformed Source" to see what TypeScript is actually processing
4. Check the TypeScript server log for errors (VS Code: "TypeScript: Open TS Server Log")

## Architecture

This plugin uses a transform-first architecture:

1. **Preprocessing** — Higher-kinded `F<A>` references are rewritten to valid TypeScript
2. **Macro expansion** — Macros (`@derive`, `comptime`, etc.) are expanded
3. **Source mapping** — A source map tracks the transformation
4. **Position mapping** — IDE features map positions back to original source

The same transformation pipeline is used by:

- Build tools (via `unplugin-typesugar`)
- CLI (via `@typesugar/transformer`)
- This language service plugin

This ensures consistent behavior across all tools.
