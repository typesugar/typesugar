---
"@typesugar/macros": minor
"@typesugar/transformer-core": minor
"@typesugar/transformer": minor
---

An import of a namespace no longer counts as an import by name of the instances in it. `import { Get }`, to write the type, made the package's `Get.string` nearer than your own `Get<string>` that comes with another import. Now `Get.string` is as near as the package's other instances, so yours is used, and TS9053 says so. A type's own instance, `Money.Eq`, is still as near as the name `Money`. To choose a member of a namespace, give it a name: `/** @impl */ const text: Get<string> = Get.string`.
