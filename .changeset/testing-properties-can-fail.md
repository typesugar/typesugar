---
"@typesugar/testing": minor
---

**Breaking:** property tests that passed without checking anything can now fail, and mocks cover optional methods.

- `forAll` fails when the property returns `false`. It runs async properties one after another and returns a promise, so `await` it. A property that returned `false` on purpose now fails; return nothing instead.
- `@derive(Arbitrary)` generates values of the declared type: literals, enums, unions, nested and recursive objects, arrays, tuples, records, `Date`, `Map` and `Set`. It used to emit `{}` or `[]` for these. An absent optional property is now left out, not set to `undefined`. A type it can't generate is a compile error: a required method, a private member, a branded primitive, `symbol`, or a generic declaration.
- A seed gives different values than before, and consecutive seeds give unrelated ones. The first field of a type used to cover about 4% of its range in a default run. Snapshots of generated values need updating.
- The `forAll` failure message can print any input, including `bigint`, `Map` and `NaN`.
- `mock<T>()` and `@mock` include optional methods, so code that checks `if (service.onError)` now finds one. Pass `{ onError: undefined }` to leave it out. In `MockOf<T>` an optional method is a mock function: stub it with `mockImplementation`, because assigning a plain function no longer compiles.
- Methods a class instance inherits now count as defaults: `mock<Repo>(new Repo())` runs the class's methods, with the mock as `this`. The mock has the instance's own fields only: a method that reads a `#private` field throws, and one that reads a getter gets `undefined`.
- `@typesugar/testing/macros` no longer exports `powerAssertMacro` and `comptimeAssertMacro`. Use `assertMacro` and `staticAssertMacro`.
