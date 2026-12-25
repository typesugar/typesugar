/**
 * Adds a mention of `typesugar/instances` to the main type files, after the build.
 *
 * An `/instances` entry is only read where it is part of the user's program (PEP-073), so
 * `index.d.ts` has to name it. Written in `src/index.ts`, the line would be dropped: the bundler of
 * the declarations leaves out an export of nothing.
 */
import { appendFile, access } from "node:fs/promises";

const dist = new URL("../dist/", import.meta.url);

for (const [main, instances] of [
  ["index.d.ts", "instances.d.ts"],
  ["index.d.cts", "instances.d.cts"],
]) {
  await access(new URL(instances, dist));
  const specifier = `./${instances.replace(/\.d\.(c?)ts$/, ".$1js")}`;
  await appendFile(new URL(main, dist), `export type {} from "${specifier}";\n`);
}
