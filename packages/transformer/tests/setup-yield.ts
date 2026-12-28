/**
 * Let the event loop go round after every test.
 *
 * Vitest runs a file's synchronous tests back to back without returning to the
 * event loop, so a worker cannot answer its own RPC traffic until the file
 * ends. On a slow runner a file of synchronous whole-program tests can exceed
 * vitest's 60s RPC timeout, and the run fails with "Timeout calling
 * onTaskUpdate" even though every test passed. A timer lets pending I/O,
 * including those RPC replies, be processed between tests. `setImmediate` isn't
 * enough: the next test can start before the loop reads any I/O, so that
 * `beforeAll` and the first two tests count as one block.
 */
import { afterEach } from "vitest";

/** The real one, where a test has left a fake in its place. */
const { setTimeout } = globalThis;

afterEach(() => new Promise<void>((resolve) => setTimeout(resolve)));
