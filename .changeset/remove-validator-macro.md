---
"@typesugar/core": minor
"@typesugar/macros": minor
"@typesugar/reflect": minor
"typesugar": minor
---

**`validator<T>()` and its type `ValidationResult` are gone.** It accepted a union member with a field missing (`{ kind: "circle" }` for `{ kind: "circle"; r: number } | …`), and refused every array. `@typesugar/validate` does the job, and checks the whole type:

- `is<T>()` where you only ask whether the value fits. It is a type guard: `const isUser = is<User>(); if (isUser(data)) data.name;`
- `validate<T>()` where you read the errors. Each has a path and a message: `const r = validate<User>()(data);`
