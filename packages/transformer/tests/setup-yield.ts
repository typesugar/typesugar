/**
 * Let the event loop go round after every test.
 *
 * Vitest runs a file's synchronous tests back to back without returning to the
 * event loop, so a worker cannot answer its own RPC traffic until the file
 * ends. On a slow runner a file of synchronous whole-program tests can exceed
 * vitest's 60s RPC timeout, and the run fails with "Timeout calling
 * onTaskUpdate" even though every test passed. Between two `setImmediate`s the
 * loop reads pending I/O, including those RPC replies. After only one, the next
 * test can start before that.
 */
import { afterEach } from "vitest";

/** The real one, where a test has left a fake in its place. */
const { setImmediate } = globalThis;

afterEach(() => new Promise<void>((resolve) => setImmediate(() => setImmediate(resolve))));
