---
"@typesugar/transformer": minor
---

`typesugar run` keeps the expanded files in `.typesugar-cache/transforms` and uses them on the next run, without `--cache`. A small script takes 0.3 s the second time instead of 0.8 s. `--no-cache` turns it off, and `--cache <dir>` keeps the files somewhere else.

The files hold every value that `comptime` read, so the folder has a `.gitignore` that keeps it out of git and npm packages. An entry that no run has used for 30 days is removed. With `--cache <dir>`, a folder that has other files in it is yours to ignore. Don't save it in CI if `comptime` reads a secret there: the [guide](https://github.com/typesugar/typesugar/blob/main/docs/PERFORMANCE.md#in-ci) has the details, and a step for GitHub Actions.

For `diskCache` in the bundler plugins too: builds at the same time can share the folder, where one used to drop what the others had kept. A damaged entry counts as none, where some stopped the build. The `manifest.json` is gone, and with it `DiskTransformCache`'s `save()` and `size`.

Also fixed: `typesugar run` of one script several times at once could fail with `Cannot find module`, and a run that was killed could leave the expanded script beside its source.
