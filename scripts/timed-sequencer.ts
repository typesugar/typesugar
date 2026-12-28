/**
 * Vitest sequencer for CI: splits the test files between shards by measured time,
 * and runs the longest first. Vitest's own split gives each shard the same number
 * of files, so one shard can take far longer than the rest.
 *
 * Every shard computes the whole split and keeps its own part, so the result must
 * depend only on the file list and test-times.json. A file missing from
 * test-times.json still runs; it is treated as quick until the times are updated
 * with scripts/update-test-times.mjs.
 */
import { readFileSync } from "node:fs";
import { relative, sep } from "node:path";
import { BaseSequencer, type WorkspaceSpec } from "vitest/node";

const times: Record<string, number> = JSON.parse(
  readFileSync(new URL("./test-times.json", import.meta.url), "utf8")
);

/** Seconds to start a worker and import one file, on a CI runner: vitest's "collect" time per file. */
const START_UP = 3;

export default class TimedSequencer extends BaseSequencer {
  /** [path, seconds, spec] for each file, longest first. */
  #ordered(specs: WorkspaceSpec[]) {
    return specs
      .map((spec) => {
        const file = relative(this.ctx.config.root, spec.moduleId).split(sep).join("/");
        return [file, (times[file] ?? 0) + START_UP, spec] as const;
      })
      .sort(([fa, a], [fb, b]) => b - a || (fa < fb ? -1 : 1));
  }

  async shard(specs: WorkspaceSpec[]) {
    const { index, count } = this.ctx.config.shard!;
    const load = new Array<number>(count).fill(0);
    const mine: WorkspaceSpec[] = [];
    for (const [, seconds, spec] of this.#ordered(specs)) {
      const emptiest = load.indexOf(Math.min(...load));
      load[emptiest] += seconds;
      if (emptiest === index - 1) mine.push(spec);
    }
    return mine;
  }

  async sort(specs: WorkspaceSpec[]) {
    return this.#ordered(specs).map(([, , spec]) => spec);
  }
}
