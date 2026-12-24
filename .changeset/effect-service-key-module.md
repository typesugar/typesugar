---
"@typesugar/effect": minor
---

**Breaking:** the key `@service` gives a service changes from the interface's name (`"Database"`) to `<package>/<path in the package>/<name>` (`"my-app/src/db/Database"`). Effect looks services up by this string alone, so two `Database` services in different modules used to share one implementation. Code that uses the generated tag (`DatabaseTag`, `Database.Tag`) needs no change. Code that repeats the key by hand, such as `Context.GenericTag("Database")`, no longer finds the service: use the generated tag. The new key also appears in Effect's "Service not found" message. If you use the disk cache (the bundler plugins' `diskCache`, `typesugar run --cache`), delete its directory once (`.typesugar-cache` by default), because cached output keeps the old keys.
