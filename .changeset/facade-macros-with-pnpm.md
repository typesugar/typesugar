---
"@typesugar/transformer": patch
---

With pnpm or Yarn Plug'n'Play, a file that imports `typesugar` no longer gets the warning "macro package 'typesugar' declares macros at '@typesugar/macros' but loading it failed". The macros of a package that names another one for them are now looked up from that package. They were looked up from the project, which can't see the other one there. Where the project has another version of it, the wrong one loaded.
