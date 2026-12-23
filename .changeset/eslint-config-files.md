---
"@typesugar/eslint-plugin": patch
---

`configs.recommended` and `configs.full` now select `.ts` and `.tsx` files themselves. With
only a typesugar config in `eslint.config.js`, ESLint used to ignore every TypeScript file.
They still set no parser: put `...tseslint.configs.recommended` from `typescript-eslint`
before them. They no longer change rules for `.mts` and `.cts` files, which the processors skip.
