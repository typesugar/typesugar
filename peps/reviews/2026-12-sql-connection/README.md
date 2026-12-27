# Evidence for PEP-077

Programs behind [PEP-077](../../PEP-077-sql-connection.md), run on 27 December 2026 with Node 22.23 on `main` (91bbef742) and on #332 (8921e2d1e). To run them, install `@typesugar/sql` 0.3.0, `@typesugar/typeclass`, `better-sqlite3`, `pg` and `@types/pg`.

| Program                         | Shows                                                                                                                                                      |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node shared-connection.mjs`    | Two programs on one connection: the second transaction fails with `cannot start a transaction within a transaction`; a `run` that reported success is lost |
| `typesugar run f-any-effect.ts` | A `Connection<F, C>` for any effect: `Transactor.from(client)` is TS9001, `Connection<unknown, Client>`, on both                                           |
| `node interp-cost.mjs`          | 200,000 steps: 13 ms with an `await` loop, 68 ms through a `Monad` dictionary (median of 7)                                                                |
