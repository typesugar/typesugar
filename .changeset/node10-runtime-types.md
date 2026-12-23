---
"@typesugar/macros": minor
---

**Breaking:** with `moduleResolution: node10`, code that used the functions imported from `typesugar` may now report type errors, as it already does under `bundler` and `nodenext`. `summon`, `implicit`, `derive` and the others had type `any` there, because TypeScript couldn't find the types of `@typesugar/macros/runtime`, and `skipLibCheck` hid the error. They now have their real types. `includeJson` returns `unknown` unless you give it a type argument: `includeJson<Config>("./config.json")`.
