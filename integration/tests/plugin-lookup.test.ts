/**
 * Integration test: tsserver finds the plugin from tsconfig.json alone.
 *
 * An editor that runs the project's own node_modules/typescript passes no
 * plugin locations: tsserver looks in the node_modules it was started from.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prepareFixture, type PreparedFixture } from "../lib/fixture-manager.js";
import { initSession, openFile, getDiagnostics, type TsSession } from "../lib/assertions.js";

describe("plugin lookup (basic-project)", () => {
  let fixture: PreparedFixture;
  let session: TsSession;

  beforeAll(async () => {
    fixture = await prepareFixture("basic-project", { ownTypeScript: true });
    session = await initSession(fixture);
  }, 60000);

  afterAll(async () => {
    await session?.client.dispose();
    fixture?.cleanup();
  });

  it("loads from the project's node_modules, beside its TypeScript", async () => {
    expect(fixture.tsserverPath.startsWith(fixture.dir)).toBe(true);
    const { file } = openFile(session, "src/macros.ts");
    const messages = (await getDiagnostics(session, file)).map((d) => d.text);
    expect(messages.some((m) => m.includes("macro error test"))).toBe(true);
  });
});
