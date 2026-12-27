---
"@typesugar/effect": minor
---

**Removed: `@fused`, `fusePipeline()` and the testing helpers.** Effect and your test runner do what the helpers did. `@fused` was experimental, and joined only nested calls such as `Effect.map(Effect.map(x, f), g)`, not `pipe(…)`.

- `/** @fused */` and `fusePipeline(x)`: delete the tag, and write `x`. The code does the same.
- `testLayer(Tag, mock)`: `Layer.succeed(Tag, mock)`, or `Layer.mock(Tag, { … })` for part of a service (Effect 3.17).
- `combineLayers(a, b)`: `Layer.mergeAll(a, b)`.
- `succeedMock(v)`, `failMock(e)` and `dieMock(d)`: `() => Effect.succeed(v)`, `() => Effect.fail(e)` and `() => Effect.die(d)`.
- `mockService`, `assertCalled`, `assertNotCalled` and `assertCalledTimes`: your test runner's mocks, such as `vi.fn` and `expect(fn).toHaveBeenCalledWith(…)`.

`@typesugar/testing` is no longer a dependency of the package.
