# Editor Setup

typesugar's editor support is a **TypeScript server plugin**, `@typesugar/transformer/language-service`.
It runs inside your editor's own TypeScript server (tsserver), serves macro-expanded code to
TypeScript, and maps every position back to your source. Diagnostics (TypeScript's and
typesugar's TS9xxx), completions, hover, go-to-definition, references, rename, signature help and
TypeScript's quick fixes then work through macros in any editor whose TypeScript support is tsserver-based.

The plugin is typesugar's only editor engine.

## Set up the project (every editor)

1. Install the transformer as a direct devDependency, so the TypeScript server can find the
   plugin in your project's `node_modules` (with pnpm, a transitive install through `typesugar`
   is not enough):

   ```bash
   npm install --save-dev @typesugar/transformer
   ```

   In a pnpm workspace with hoisting turned off (`hoist=false`), install it in the workspace root.
   TypeScript looks for plugins from its own location in the root's store, so it can't see one
   installed only in a workspace package.

2. Add the plugin to `tsconfig.json`:

   ```json
   {
     "compilerOptions": {
       "plugins": [{ "name": "@typesugar/transformer/language-service" }]
     }
   }
   ```

   Plugins in `tsconfig.json` only affect editors; `tsc` ignores them. Use the same `name`
   everywhere. The VS Code extension registers the same engine under the wrapper name
   `@typesugar/ts-plugin`; don't list that one. With the extension installed, it loads the
   extension's copy, not your project's.

3. Make the editor use the project's TypeScript (`node_modules/typescript`), not one bundled with
   the editor. TypeScript looks for `tsconfig.json` plugins next to the TypeScript it runs from,
   so with a bundled TypeScript the plugin isn't found. The sections below say how per editor.

The plugin's only option is `"verbose": true` (or `TYPESUGAR_VERBOSE=1` in the TypeScript
server's environment), which logs what it does to the TypeScript server log.

### TypeScript 7

TypeScript 7 (the native port) has no tsserver plugin API, so typesugar's editor support doesn't
work with it yet. The editor has to run TypeScript 6: on another version, the plugin refuses to
load, and the TypeScript server's log [says so](./troubleshooting.md#typescript-7).

In a project whose `typescript` is 7, the editor has to run a TypeScript 6 of its own:

- **VS Code with typesugar's extension:** choose VS Code's version with "TypeScript: Select TypeScript
  Version". It has to be a 6. Macro packages from outside typesugar show as unapproved there
  ([why](#vs-code-cursor)).
- **vtsls:** [give it a TypeScript 6](#neovim).
- **Other editors:** use TypeScript 6 in the project.

## VS Code / Cursor

Install the typesugar extension. It needs VS Code 1.96 or later, or an editor built on it:

1. Open Extensions (Cmd/Ctrl+Shift+X)
2. Search for "typesugar"
3. Click Install

Or from the command line:

```bash
code --install-extension typesugar.typesugar-vscode
```

The extension bundles the plugin and registers it with VS Code's TypeScript server, so the
language features work without the `tsconfig.json` entry and with either VS Code's TypeScript or
the workspace version, whichever is [TypeScript 6](#typescript-7). If `tsconfig.json` does list the plugin (for other editors on your team),
the project's installed copy is used and the bundled one stands down; to use the project's copy,
select the workspace TypeScript ("TypeScript: Select TypeScript Version" → "Use Workspace
Version", or `"typescript.tsdk": "node_modules/typescript/lib"` in `.vscode/settings.json`).

::: warning Projects with typesugar config
The bundled plugin can't load typesugar config yet (`typesugar.config.*`, `.typesugarrc*`, or
`"typesugar"` in `package.json`). It uses the default settings, and reports macro packages you
approved there as unapproved. Use the project's copy instead: list the
plugin in `tsconfig.json` and select the workspace TypeScript, as above. That needs TypeScript 6 in
the project.
:::

The extension adds:

- **typesugar: Expand Macro at Cursor**: opens the expansion of the macro under the cursor in a
  side editor.
- **typesugar: Show Transformed Source**: a diff of the file against what TypeScript sees after
  expansion.
- **Inlay hints** after expression-macro calls, showing the expansion
  (`fieldNames<User>()  = ["id", "name"]`). VS Code only asks the TypeScript server for inlay
  hints when at least one `typescript.inlayHints.*` setting is on, for example
  `"typescript.inlayHints.variableTypes.enabled": true`.
- Syntax highlighting for `let:`/`yield:` blocks, the `<<` bind operator, `match: switch`, macro
  calls and JSDoc tags, and unit literals (`` units`42 km` ``).

Both commands are in the command palette and in the editor's context menu.

One setting:

```json
{
  // Evaluate comptime(...) blocks in the editor (trusted workspaces only).
  // Off by default: comptime code runs with the editor's privileges.
  "typesugar.comptimeInEditor": false
}
```

A repository can't turn `comptimeInEditor` on from its own `tsconfig.json`; only this setting or
`TYPESUGAR_COMPTIME_IN_EDITOR=1` in the editor's environment can. The setting can come from the
repository's `.vscode/settings.json`, in a folder you trust. See
[Compile-Time Evaluation](../guides/comptime.md).

Leave VS Code's `js/ts.experimental.useTsgo` setting off. It replaces the TypeScript server with
TypeScript's native one, which loads no plugins, so typesugar stops working.

### Workspace Trust

The plugin runs the project's macro packages as you type (the project's own copy also runs its
`typesugar.config`), so the
extension only runs in folders you trust. In
[Restricted Mode](https://code.visualstudio.com/docs/editing/workspaces/workspace-trust) the
extension is disabled and its TypeScript server plugin is not registered; trust the folder to turn
it on. From VS Code 1.130, VS Code's own TypeScript support is off in Restricted Mode too. On older
versions it runs with VS Code's bundled TypeScript, which doesn't load the project's
`tsconfig.json` plugins. See [Security](../SECURITY.md#opening-an-untrusted-repository-in-your-editor)
for the details, including the one prompt not to accept in an untrusted folder.

## Other editors

Other editors reach tsserver through
[`typescript-language-server`](https://github.com/typescript-language-server/typescript-language-server)
or [`vtsls`](https://github.com/yioneko/vtsls), and both load tsserver plugins. Set up the project
as above, then make sure the server uses the project's TypeScript. The snippets below follow each
editor's standard TypeScript configuration. We test the plugin inside tsserver loaded from
`tsconfig.json` (what these servers run) and the VS Code extension, not each editor's own setup, so
please [report](https://github.com/typesugar/typesugar/issues) what
works or doesn't. The expansion commands are VS Code only; elsewhere, run
`npx typesugar expand <file>` (add `--diff` for a diff).

These editors load `tsconfig.json` plugins from the project's `node_modules` without asking
whether you trust the project, so opening a repository runs its macros. Open a repository you
don't trust somewhere disposable (a container or VM); see
[Security](../SECURITY.md#opening-an-untrusted-repository-in-your-editor).

### Neovim

**`ts_ls` (typescript-language-server)** loads `tsconfig.json` plugins and prefers the project's
`node_modules/typescript` when it exists, so the project setup is enough:

```lua
-- nvim-lspconfig
require("lspconfig").ts_ls.setup({})
-- Neovim 0.11+: vim.lsp.enable("ts_ls")
```

**vtsls** uses its bundled TypeScript unless told otherwise. Either let it use the workspace
version (the `tsconfig.json` entry is then picked up):

```lua
require("lspconfig").vtsls.setup({
  settings = {
    vtsls = { autoUseWorkspaceTsdk = true },
  },
})
```

In a project on TypeScript 7, give vtsls a TypeScript 6 instead (the one bundled with vtsls 0.3 is
5.9):

```bash
npm install --prefix ~/.local/share/typescript-6 typescript@6
```

and load the plugin as a global plugin. `location` is the directory whose `node_modules` contains
`@typesugar/transformer`:

```lua
require("lspconfig").vtsls.setup({
  settings = {
    vtsls = {
      typescript = {
        globalTsdk = vim.fn.expand("~/.local/share/typescript-6/node_modules/typescript/lib"),
      },
      tsserver = {
        globalPlugins = {
          {
            name = "@typesugar/transformer/language-service",
            location = vim.fn.getcwd(),
            enableForWorkspaceTypeScriptVersions = true,
          },
        },
      },
    },
  },
})
```

### Zed

Unverified: we haven't confirmed that Zed's vtsls loads the plugin; please
[report](https://github.com/typesugar/typesugar/issues) whether it does. Zed's TypeScript support
uses vtsls by default. With the project setup above, tell vtsls to use the workspace TypeScript in
`.zed/settings.json`:

```json
{
  "lsp": {
    "vtsls": {
      "settings": {
        "vtsls": { "autoUseWorkspaceTsdk": true }
      }
    }
  }
}
```

For a project on TypeScript 7, put the Neovim section's `globalTsdk` and `globalPlugins` under
`lsp.vtsls.settings.vtsls` instead.

### Sublime Text

Install [LSP](https://packagecontrol.io/packages/LSP) and
[LSP-typescript](https://packagecontrol.io/packages/LSP-typescript) (typescript-language-server).
It uses the project's TypeScript when there is one, so the project setup is enough. To load the
plugin globally instead, add it in Preferences → Package Settings → LSP → Servers →
LSP-typescript:

```json
{
  "initializationOptions": {
    "plugins": [
      { "name": "@typesugar/transformer/language-service", "location": "/path/to/project" }
    ]
  }
}
```

### Helix

Helix runs `typescript-language-server` for TypeScript by default, which picks up the
`tsconfig.json` plugin from the project's TypeScript; the project setup is enough. To pass the
plugin explicitly, in `languages.toml`:

```toml
[language-server.typescript-language-server.config]
plugins = [{ name = "@typesugar/transformer/language-service", location = "/path/to/project" }]
```

### Emacs

Both **lsp-mode** (its `ts-ls` client) and **eglot** run `typescript-language-server`, which picks
up the `tsconfig.json` plugin from the project's TypeScript, so the project setup is enough. With
lsp-mode you can also register the plugin globally:

```elisp
(setq lsp-clients-typescript-plugins
      (vector (list :name "@typesugar/transformer/language-service"
                    :location "/path/to/project")))
```

### JetBrains IDEs (WebStorm, IntelliJ)

Unverified: it may work if WebStorm uses the project's TypeScript (Settings → Languages &
Frameworks → TypeScript → TypeScript: the project's `node_modules/typescript`), since WebStorm runs
tsserver for its TypeScript service. Please [report](https://github.com/typesugar/typesugar/issues)
whether it does. `typesugar check` and `typesugar expand <file>` work from the terminal either
way.

## ESLint

### Installation

```bash
npm install --save-dev eslint typescript-eslint @typesugar/eslint-plugin
```

typescript-eslint needs TypeScript 6 in the project: npm refuses to install it next to 7.

### Configuration (eslint.config.js)

```javascript
import tseslint from "typescript-eslint";
import typesugar from "@typesugar/eslint-plugin";

export default [
  // The TypeScript parser and rules
  ...tseslint.configs.recommended,

  // Lets ESLint read macro syntax, and stops --fix from deleting it
  typesugar.configs.recommended,

  // Your other configs...
];
```

typesugar's config doesn't set a parser. Without typescript-eslint, ESLint parses TypeScript
as JavaScript and stops at the first type annotation.

### Full Transformer Mode

To lint the expanded code instead, use the full processor, which runs the transformer:

```javascript
import tseslint from "typescript-eslint";
import typesugar from "@typesugar/eslint-plugin";

export default [
  ...tseslint.configs.recommended,
  typesugar.configs.full,
  // Your other configs...
];
```

It is slower and also reports problems in generated code. Use it only when you need to lint
`const r = let: { … }`, which the recommended config can't parse.

Each typesugar `configs.*` entry is a single flat-config object, so put it in the array as
is (spreading it with `...` throws "is not iterable"). The plugin needs ESLint 9 or
later; legacy `.eslintrc` configs are not supported.

### What the Plugin Does

ESLint sees your source before macro expansion. Without the plugin:

- "Decorators are not valid here" stops ESLint on `@derive(Eq)` above an interface.
- `requires:`, `let:` and `match:` are unused labels, and `eslint --fix` deletes them.
- Imports that only a macro uses are unused.

[The plugin's README](https://github.com/typesugar/typesugar/tree/main/packages/eslint-plugin#readme)
lists what each config changes.

## Prettier

typesugar works with Prettier out of the box — all source is standard TypeScript.

### Recommended Setup

```json
// .prettierrc
{
  "semi": true,
  "singleQuote": false,
  "trailingComma": "es5"
}
```

## Verify IDE Setup

### Check 1: No false errors

In a file with macros there should be no red squiggles on macro calls, and derived methods should
have proper types. In VS Code, **typesugar: Show Transformed Source** shows what TypeScript sees.

### Check 2: Go to Definition

For a derived method like `.equals()`, go-to-definition should work and point to your source or
the derive macro.

### Check 3: Autocomplete

Type `user.` on a derived class and check that autocomplete suggests the derived methods with
correct signatures.

## Troubleshooting

### Macros show as errors, or nothing is typesugar-aware

If the VS Code extension's copy of the plugin can't start, each file that imports typesugar shows
an error on that import: "typesugar's editor plugin failed to load", with the reason. If there is no
such error, run `npx typesugar doctor`, which checks that an editor can find the plugin, then:

1. Check that the TypeScript server loaded the plugin: its log has `[typesugar]` lines (VS Code:
   "TypeScript: Open TS Server Log"; with `"verbose": true` in the plugin entry there are more).
   If it has `Couldn't find @typesugar/transformer/language-service`, the `Failed to load module`
   line above says why: the plugin isn't installed where TypeScript looks, or it threw an error.
2. Outside VS Code, check that the server uses the project's TypeScript and that
   `@typesugar/transformer` is a direct devDependency.
3. Check that the editor runs TypeScript 6. In VS Code, the `js/ts.experimental.useTsgo` setting
   makes it run TypeScript 7.
4. Restart the TypeScript server (VS Code: "TypeScript: Restart TS Server").

### "Cannot find name 'comptime'"

1. Ensure `typesugar` is installed
2. Add the import: `import { comptime } from "typesugar"`
3. Check that the plugin is loaded (above)

### No inlay hints

VS Code: turn on at least one `typescript.inlayHints.*` setting (and keep
`editor.inlayHints.enabled` on). Other editors: enable inlay hints in the editor and in the
TypeScript server's preferences.

### ESLint shows false positives

1. Install `@typesugar/eslint-plugin`
2. Add to your ESLint config
3. Restart ESLint server

### Slow IDE performance

1. Exclude `node_modules` and `dist` from TypeScript checking
2. Use project references for large codebases
3. Consider the lightweight ESLint processor instead of full mode

## Next Steps

- [Troubleshooting](./troubleshooting.md) for more common issues
- [Getting Started](./index.md) to continue setup
