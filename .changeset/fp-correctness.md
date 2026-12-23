---
"@typesugar/fp": patch
---

IO no longer leaks a resource when a program is cancelled or fails part-way, and `memoize` no longer returns another argument's result.

**IO**

- `IO.bracket` runs `release` when `use` throws instead of returning a failing program.
- A cancel (from `IO.race`, `IO.timeout` or `runIOCancelable`) no longer interrupts an acquire or a finalizer. It waits for an acquire, then releases; a finalizer runs to its end. So an acquire that waits, such as `sem.acquire()` inside `IO.bracket`, holds up the cancel until it completes: use `Semaphore.withPermit`, whose wait can be cancelled. So can that of `ResourcePool.borrow`, which no longer loses the resource.
- Cancelling `IO.both`, `IO.parTraverse` or `IO.parSequence` cancels every branch and waits for their finalizers. Before, the branches ran on. When the function given to `parTraverse` throws, the programs already started are cancelled too.
- A program cancelled during its last synchronous step ends as cancelled; its result is discarded.
- A cancelled program can't continue through a handler when one of its finalizers fails: the finalizer's error becomes the `cause` of the `IOCancelledError`.
- New `IO.timeoutTo(io, ms, fallback)`, for a program whose result can be `null`, which `IO.timeout` can't tell from a timeout.

**Data types**

- `memoize` tells apart Maps, Sets, RegExps, class instances with private state, and functions with the same source. It used to give such arguments one cache entry. Cyclic arguments work. Class instances now share a result only with themselves, so if you create an equal instance for each call, use `memoizeWith`.
- `isLeft`, `isRight`, `isValid`, `isInvalid`, `isFailure` and `isSuccess` go by the values, so `{ left: "e", right: undefined }`, which the types allow, is a Left. `match` patterns still go by which key is present.
- `List.exists` finds a matching element that is `null`.
- `arrayFunctor`, `arrayMonad` and `arrayFoldable` pass a callback only the arguments their types name, not the index.
- Accumulating errors or logs from many elements (`Validated.traverse`, `Writer.traverse`, `combineAll`) takes linear time for arrays, List and NonEmptyList.

**New exports and types**

- The package root exports `Option`, `Either`, `List`, `NEL`, `RemoteData`, `LogWriter`, `SumWriter` and `ProductWriter` as values too, so the documented `Option.map(opt, f)` works.
- Monad instances for List, NonEmptyList, IO, State, Reader and Writer (`listMonad`, `ioMonad`, `stateMonad()`, …) and `validatedApplicative(semigroup)`, which reports the errors of both sides. `traverseArray` and `sequenceArray` accept them, with the concrete types.
- `Option` has the methods `zipWith`, `flatten` and `ap`.
- `flatMapEither()` and `flatMapValidated()` have `ap`.
