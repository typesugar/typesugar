/**
 * Makes Node refuse a file of a workspace package's old build. `vitest.config.ts` loads this into the test processes and
 * the processes they start, when there are old builds; OLD_BUILDS has their folder names.
 */
import * as module from "node:module";

const old = new Set((process.env.OLD_BUILDS ?? "").split(",").filter(Boolean));

// Since Node 22.15. Before that, there is only the warning that vitest.config.ts prints.
module.registerHooks?.({
  load(url, context, nextLoad) {
    const name = /\/packages\/([^/]+)\/dist\//.exec(url)?.[1];
    if (name && old.has(name))
      throw new Error(`The build of packages/${name} is older than its source: run \`pnpm build\``);
    return nextLoad(url, context);
  },
});
