---
"typesugar-vscode": minor
---

Drops VS Code 1.85 to 1.95: the extension needs 1.96 or later. Older versions don't pass its requests to the TypeScript server, so Expand Macro and Show Transformed Source never worked there. On those versions an installed older extension keeps its other features and gets no further updates.
