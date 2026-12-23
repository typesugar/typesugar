---
"@typesugar/transformer": patch
---

`typesugar create` writes projects that install, type-check, build and run: its versions are those of the release that wrote them, every file uses the project's name (a macro plugin that kept the template's name in its macros expanded nothing), each project gets its `.gitignore`, the app has an `index.html` and reads the environment with permission, and the macro plugin uses the current macro API and has an example you can run.
