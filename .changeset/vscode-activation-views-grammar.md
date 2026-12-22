---
"typesugar-vscode": patch
---

The extension starts when a TypeScript file opens, so `typesugar.comptimeInEditor` works without running a command first. Each expansion and diff view keeps its own text and is highlighted as the file's language. The commands say when typesugar is off for a file or the TypeScript server isn't running. Highlighting covers `yield:` on its own line, `match: switch`, the number and unit in `` units`42 km` ``, and no longer colours bit shifts, comments or strings.
