---
"@typesugar/macros": patch
---

A file can have an exported `@typeclass` and a namespace of the same name with values in it, before the interface or after it. typesugar wrote an `export const` of that name beside the namespace, and the file couldn't be loaded. Now the file's own instances for primitives (`Get.number`) are added to the namespace. A name in the namespace that such an instance would get is an error.
