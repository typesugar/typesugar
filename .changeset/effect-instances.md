---
"@typesugar/effect": minor
---

**Effect's data types have instances of std's and fp's typeclasses.** Import `@typesugar/effect`, and std's operators work on them:

- `BigDecimal` has `Eq`, `Ord`, `Hash`, `Numeric` and `Fractional`: `price * quantity + shipping`, `total < limit`.
- `Duration` has `Eq`, `Ord`, `Hash`, `Semigroup` and `Monoid`, and `DateTime`, `DateTime.Utc` and `DateTime.Zoned` have `Eq`, `Ord` and `Hash`. `===` and `<` compare as Effect's `Equivalence` and `Order` do, so `Duration.millis(1) === Duration.nanos(1000000n)` is true.
- `seq:` works over Effect's `Option`, `Either`, `Stream` and `STM`, with the import it needs for `Effect`: `import "@typesugar/effect/syntax/do"`.
- `summon<Monad<EffectOptionF>>()`, `summon<MonadError<EffectOptionF, undefined>>()`, `summon<Functor<ChunkF>>()` and `summon<Foldable<ChunkF>>()` find the instances for fp's typeclasses, which were declared for copies of them inside the package.

The methods of `effectFunctor()`, `effectMonad()`, `chunkFunctor`, `effectOptionMonad` and the other instances have the types they compute, such as `Option<B>`, where they had `Kind<EffectOptionF, B>`. TypeScript doesn't take them for a parameter of type `Monad<EffectOptionF>` then, as it doesn't take fp's `optionMonad` for a `Monad<OptionF>`. Pass `summon<Monad<EffectOptionF>>()` there. `--strict` refuses that as well: cast the instance, `effectOptionMonad as unknown as Monad<EffectOptionF>`.

**The oldest supported Effect is 3.11**, where it was 3.0. The instances for `DateTime` need Effect 3.6, and turning a number into a `BigDecimal` needs `BigDecimal.unsafeFromNumber`, from 3.11. With an older Effect, npm stops the install with `ERESOLVE`, and pnpm warns. If it is installed all the same, importing the package fails before 3.6 (`'effect' does not provide an export named 'DateTime'`), and from 3.6 to 3.10 the number conversion throws. Upgrade `effect` to 3.11 or later.
