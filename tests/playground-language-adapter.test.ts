/** Where the playground's editor shows the type errors that `/api/ls` found. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PlaygroundLanguageAdapter,
  type TypeProblem,
} from "../docs/.vitepress/components/playground-language-adapter.js";

type Markers = Array<{ message: string; startColumn: number }>;

/** An editor holding one line of text, and a type checker that always finds `error`. */
function setUp(error: { start: number; length: number }) {
  let markers: Markers = [];
  let problems: TypeProblem[] = [];
  const provider = () => ({ dispose() {} });
  const monaco = {
    MarkerSeverity: { Error: 8, Warning: 4, Info: 2 },
    languages: {
      registerCompletionItemProvider: provider,
      registerHoverProvider: provider,
      registerDefinitionProvider: provider,
    },
    editor: {
      setModelMarkers: (_model: unknown, _owner: string, next: Markers) => (markers = next),
    },
  };
  const model = {
    getPositionAt: (offset: number) => ({ lineNumber: 1, column: offset + 1 }),
  };
  const getDiagnostics = vi.fn(async () => [
    { ...error, messageText: "found", category: 1, code: 2304 },
  ]);
  const client = { async updateFile() {}, async setSourceMap() {}, getDiagnostics, dispose() {} };
  const adapter = new PlaygroundLanguageAdapter(client as never, (next) => (problems = next));
  adapter.register(monaco as never, model as never);
  adapter.markReady();
  return {
    adapter,
    getDiagnostics,
    problems: () => problems,
    columns: () => markers.map((m) => m.startColumn),
  };
}

describe("PlaygroundLanguageAdapter", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("underlines errors in code nothing expanded in", async () => {
    const { adapter, columns } = setUp({ start: 4, length: 3 });
    void adapter.updateTransformedCode("let abc", "let abc", null);
    await vi.runAllTimersAsync();
    expect(columns()).toEqual([5]);
  });

  it("reports the errors it underlines, until it is cleared", async () => {
    const { adapter, problems } = setUp({ start: 4, length: 3 });
    void adapter.updateTransformedCode("let abc", "let abc", null);
    await vi.runAllTimersAsync();
    expect(problems()).toEqual([{ message: "found", severity: "error", line: 1 }]);
    adapter.clear();
    expect(problems()).toEqual([]);
  });

  it("underlines nothing in expanded code that came without a source map", async () => {
    const { adapter, columns } = setUp({ start: 4, length: 3 });
    void adapter.updateTransformedCode("let abc", "let abc", null);
    await vi.runAllTimersAsync();
    void adapter.updateTransformedCode("macro(abc)", "let abc", null);
    await vi.runAllTimersAsync();
    expect(columns()).toEqual([]);
  });

  it("clear removes the underlines and drops a check that is still running", async () => {
    const { adapter, getDiagnostics, columns } = setUp({ start: 4, length: 3 });
    void adapter.updateTransformedCode("let abc", "let abc", null);
    await vi.runAllTimersAsync();
    expect(columns()).toEqual([5]);

    let answer!: () => void;
    getDiagnostics.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => resolve([{ start: 0, length: 1, messageText: "", category: 1, code: 1 }]);
        })
    );
    void adapter.updateTransformedCode("let xyz", "let xyz", null);
    await vi.runAllTimersAsync();
    adapter.clear();
    answer();
    await vi.runAllTimersAsync();
    expect(columns()).toEqual([]);
  });
});
