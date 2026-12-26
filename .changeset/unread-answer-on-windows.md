---
"@typesugar/transformer": patch
---

With `checker: "project"`, a macro that runs out of stack during a question to TypeScript 7.1 no longer leaves the
command waiting for ever on Windows. The process is now ended without another message to it.
