---
"@typesugar/type-system": minor
"@typesugar/fp": minor
"@typesugar/effect": patch
---

**`Kind<OptionF, number>` is an `Option<number>`.** TypeScript works `Kind<F, A>` out once it knows `F`, where it was a marker that no value fitted. So fp's instances are what they say: `optionMonad` is a `Monad<OptionF>`, and can be given to a function that asks for one, also with plain `tsc`:

```typescript
function double<F>(F: Functor<F>, fa: Kind<F, number>): Kind<F, number> {
  return F.map(fa, (x) => x * 2);
}

const n: Option<number> = double(optionMonad, Some(21)); // TS2345 before
```

- **A typeclass of your own that others extend** should extend `HigherKinded<F>`, from `@typesugar/type-system`: `interface Functor<F> extends HigherKinded<F>`. TypeScript then finds `F` when a function that asks for your `Functor<F>` is given an instance of a typeclass that extends it.
- **`composeFunctor` returns a `Functor<ComposeF<F, G>>`,** which takes real values: `composeFunctor(arrayFunctor, optionFunctor)` maps over an `Option<number>[]`. It was a `Functor<[F, G]>`, which took none.
- **`Apply<F, A>` is gone from `@typesugar/type-system`.** It computed what `Kind` left as a marker. Write `Kind<F, A>`.
- **`__kind__` is no longer a member of an applied type.** Code that read `Kind<OptionF, number>["__kind__"]` has to name the type itself.
