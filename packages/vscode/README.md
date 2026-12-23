# typesugar-vscode

> 📖 **Full documentation:** [Editor Setup](https://typesugar.org/getting-started/editor-setup). The microsite is the canonical reference; this README is a quickstart.

> VS Code / Cursor extension for typesugar.

## Overview

The typesugar VS Code extension (package `typesugar-vscode`, private: it is not published to npm)
adds typesugar to VS Code's built-in TypeScript support. All language features come from the
TypeScript server plugin `@typesugar/ts-plugin` (a thin wrapper around
`@typesugar/transformer/language-service`), which the extension bundles and registers through
`typescriptServerPlugins`. That plugin is typesugar's single editor engine; the extension doesn't
start a separate language server.

## Features

### From the TypeScript server plugin

VS Code's own TypeScript features become macro-aware: the plugin serves macro-expanded code to
TypeScript and maps positions back to your source.

- **Diagnostics**: TypeScript errors and typesugar's macro errors (TS9xxx), at your source
  positions; an error TypeScript finds in code a macro generated is shown at the nearest code
  of yours around it (an `@impl` instance's missing member, at the instance)
- **Completions, hover, go-to-definition, references, rename, signature help** through macro
  expansions
- TypeScript's **quick fixes** in files with macros
- **Inlay hints** after expression-macro calls showing the expansion
  (`fieldNames<User>()  = ["id", "name"]`). VS Code only asks for inlay hints when at least one
  `typescript.inlayHints.*` setting is on.

### From the extension

| Command                                                            | What it does                                                      |
| ------------------------------------------------------------------ | ----------------------------------------------------------------- |
| `typesugar: Expand Macro at Cursor` (`typesugar.expandMacro`)      | Opens the expansion of the macro under the cursor beside the file |
| `typesugar: Show Transformed Source` (`typesugar.showTransformed`) | Diff of the file against what TypeScript sees after expansion     |

Both are in the command palette and the editor context menu for TypeScript files. They ask the
plugin through custom tsserver requests, so they show the current buffer, saved or not.

TextMate grammars highlight `let:`/`yield:` blocks, the `<<` bind operator, `match: switch`, macro
calls such as `comptime(...)`, macro JSDoc tags such as `@impl`, and unit literals such as
`` units`42 km` ``.

To try it, open this file in a project with typesugar installed and run Expand Macro on
`fieldNames`:

```typescript
import { fieldNames } from "@typesugar/macros";

interface User {
  id: number;
  name: string;
}

export const columns = fieldNames<User>(); // ["id", "name"]
```

## Installation

The extension needs VS Code 1.96 or later, or an editor built on it.

### From VSIX

```bash
# In the typesugar repo
cd packages/vscode
pnpm run package
code --install-extension typesugar-*.vsix
```

The extension's bundled plugin works with VS Code's bundled TypeScript and with the workspace
version, if that is TypeScript 6. If your `tsconfig.json` also lists `@typesugar/transformer/language-service` (needed for
other editors), the project's installed copy is used and the bundled one stands down.

The bundled plugin can't load typesugar config yet (`typesugar.config.*`, `.typesugarrc*`, or
`"typesugar"` in `package.json`), so it uses the default settings and reports macro packages you
approved there as unapproved. If your project has such config, list the plugin in `tsconfig.json`
and select the workspace TypeScript, as
[Editor Setup](https://typesugar.org/getting-started/editor-setup) describes. That needs TypeScript 6
in the project.

## Settings

| Setting                      | Description                                                                                                      | Default |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------- |
| `typesugar.comptimeInEditor` | Evaluate `comptime(...)` in the editor. Trusted workspaces only: comptime code runs with the editor's privileges | `false` |

The setting reaches the plugin through the TypeScript extension's `configurePlugin` API. A
repository can't switch it on from its own `tsconfig.json`, but its `.vscode/settings.json` can in a
folder you trust.

VS Code's `js/ts.experimental.useTsgo` setting must stay off: it replaces the TypeScript server
with TypeScript's native one, which loads no plugins, so typesugar stops working.

## Workspace Trust

The plugin runs the workspace's macro packages inside the TypeScript server (the project's own
copy also runs its `typesugar.config`), so the extension declares `"untrustedWorkspaces": { "supported": false }`: in Restricted
Mode it is disabled and its plugin is not registered, until you trust the folder. See
[Security](https://typesugar.org/SECURITY#opening-an-untrusted-repository-in-your-editor) for what
VS Code's own TypeScript support does in Restricted Mode, and for other editors.

## Development

```bash
pnpm install
pnpm run build          # tsup → dist/extension.js
pnpm run build:watch
pnpm run package        # VSIX; build @typesugar/transformer and @typesugar/ts-plugin first
```

### Unit tests (vitest, mocked VS Code API)

```bash
pnpm --filter typesugar-vscode test:unit
```

Test files: `test/extension-activation.test.ts` (commands, tsserver requests, plugin
configuration, messages), `test/manifest.test.ts` (what `package.json` contributes),
`test/grammar.test.ts` (highlighting) and `test/vsix.test.ts` (the packaged extension in a
TypeScript server; needs the same builds as `package`). The plugin side of the custom requests is
tested in `packages/transformer/tests/language-service-editor.test.ts`.

### Integration tests (@vscode/test-cli)

These download and run VS Code in an Extension Development Host. Run `pnpm build` at the
repository root first: they use the built plugin and transformer. The run fails if a test
is skipped or none is found.

```bash
pnpm --filter typesugar-vscode test:integration
# Linux CI (headless)
xvfb-run -a pnpm --filter typesugar-vscode test:integration
```

Test files: `test/integration/activation.test.ts`, `test/integration/commands.test.ts`,
`test/integration/providers.test.ts` (the plugin answers `_typesugar.showTransformed`).
They use `test-fixtures/sample-project/`.

## License

MIT
