---
"@typesugar/fp": patch
---

`import { isValid } from "@typesugar/fp"` can be bundled for a browser. esbuild failed with `Could not resolve "node:readline"`, which `Console.readLine` imports. It now asks Node for that module when it reads a line.
