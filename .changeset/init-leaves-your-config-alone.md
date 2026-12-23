---
"@typesugar/transformer": patch
---

`typesugar init` adds its plugin to your bundler config's own `plugins`, not to the first array of that name in the file, and also finds configs that a function returns or a variable holds. It finds every config file name the bundler does, so it no longer writes a second config beside a `vite.config.mts` or over your `build.js`. If a package fails to install, it stops with an error and configures nothing. It installs every package its example imports (`@typesugar/std`, no longer `@typesugar/derive` and `@typesugar/reflect`), which pnpm needs, and recognises `bun.lock`.
