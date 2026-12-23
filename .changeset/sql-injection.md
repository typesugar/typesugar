---
"@typesugar/sql": minor
---

**Breaking, security:** an unchecked string or a parsed JSON value can no longer end up in the SQL text where a
name or a fragment is expected.

What to change:

- `select().join(table, on)` and `leftJoin`: `on` must be a fragment. Write
  `` sql$`p.user_id = u.id` ``, or `Fragment.raw(text)` for text you control.
- An object shaped like a fragment (`{ segments, params }`) is no longer accepted as one anywhere:
  a parsed JSON body could be one, and its text went into the SQL. Build fragments with `sql`,
  `sql$` or `new Fragment(...)`.
- Names with quotes around them (`'"order"'`) throw in `select()`, `Fragment.set`, `inList` and the
  other APIs that take a name. Pass `Fragment.ident("order")`, which `select()`, `inList`,
  `inListTyped`, `executeWithKeys` and `withGeneratedKeys` now accept.
- `Fragment.ident(name, dialect)` is now `Fragment.ident(name)`. The name is quoted for the dialect
  the query is rendered with, so it is right for MySQL without saying so.
