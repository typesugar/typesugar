import "typesugar/required";
import { implicit } from "@typesugar/typeclass";
// How a connection answers is known only to its instance: a value, or a promise of one.
interface Runs<C, R> {
  run(c: C, sql: string): R;
}
class SyncDb {
  all(sql: string): string[] {
    return [sql];
  }
}
class AsyncDb {
  async query(sql: string): Promise<string[]> {
    return [sql];
  }
}
/** @impl */
export const syncRuns: Runs<SyncDb, string[]> = { run: (c, s) => c.all(s) };
/** @impl */
export const asyncRuns: Runs<AsyncDb, Promise<string[]>> = { run: (c, s) => c.query(s) };
function run<C, R>(c: C, sql: string, R: Runs<C, R> = implicit()): R {
  return R.run(c, sql);
}
console.log(run(new SyncDb(), "a").length, (await run(new AsyncDb(), "b")).length);
