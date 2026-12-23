import * as assert from "assert";

/**
 * Calls `attempt` once a second until it returns a value, and fails after 45 seconds: before
 * Mocha's 60, because Mocha can't stop the loop of a test it timed out, and that loop would
 * go on opening tabs under the tests that follow.
 */
export async function waitFor<T>(what: string, attempt: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    const result = await attempt();
    if (result !== undefined) return result;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  assert.fail(`${what}: nothing after 45 seconds`);
}
