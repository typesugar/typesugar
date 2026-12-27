/**
 * Makes Node refuse a file of a workspace package's old build. `vitest.config.ts` loads this into the test processes and
 * the processes they start, when there are old builds; OLD_BUILDS has their folders.
 */
import * as module from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { isOld } from "./source-stamp.mjs";

const old = new Set((process.env.OLD_BUILDS ?? "").split(path.delimiter));

// Since Node 22.15. Before that, there is only the warning that vitest.config.ts prints.
module.registerHooks?.({
  load(url, context, nextLoad) {
    const file = url.startsWith("file:") ? fileURLToPath(url) : "";
    const packageDir = /^(.*[\\/]packages[\\/][^\\/]+)[\\/]dist[\\/]/.exec(file)?.[1];
    if (packageDir && old.has(packageDir)) {
      // It may have been built since vitest started.
      if (isOld(packageDir))
        throw new Error(
          `The build of packages/${path.basename(packageDir)} is older than its source: run \`pnpm build\``
        );
      old.delete(packageDir);
    }
    return nextLoad(url, context);
  },
});
