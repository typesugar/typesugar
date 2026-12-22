/**
 * What the playground page and the embedded editors share: sending code to
 * `/api/compile`, and summing up what came back.
 */

/** `superseded`: a newer request replaced this one, so ignore it. */
export type CompileOutcome<Result> =
  | { status: "ok"; result: Result }
  | { status: "failed" }
  | { status: "superseded" };

export interface CompileRequest {
  code: string;
  fileName: string;
  strict: boolean;
}

const CACHE_MAX_ENTRIES = 50;
const TIMEOUT_MS = 10_000;

export class CompileClient<Result> {
  /** Oldest first, keyed by the whole request: a hash could repeat for different code. */
  private readonly cache = new Map<string, Result>();
  private pending: AbortController | undefined;

  constructor(private readonly logName: string) {}

  /** Compiles `request`, and drops the request before it if that is still running. */
  async compile(request: CompileRequest): Promise<CompileOutcome<Result>> {
    this.cancel();
    const body = JSON.stringify(request);
    const cached = this.cache.get(body);
    if (cached !== undefined) {
      this.remember(body, cached);
      return { status: "ok", result: cached };
    }

    const controller = new AbortController();
    this.pending = controller;
    const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await fetch("/api/compile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        signal: controller.signal,
      });
      const result = response.ok ? ((await response.json()) as Result) : undefined;
      if (this.pending !== controller) return { status: "superseded" };
      if (result === undefined) {
        console.warn(`[${this.logName}] Server compile failed: ${response.status}`);
        return { status: "failed" };
      }
      this.remember(body, result);
      return { status: "ok", result };
    } catch (error) {
      if (this.pending !== controller) return { status: "superseded" };
      console.warn(`[${this.logName}] Server compile failed:`, error);
      return { status: "failed" };
    } finally {
      clearTimeout(timeout);
      if (this.pending === controller) this.pending = undefined;
    }
  }

  /** Drops the running request, if there is one. */
  cancel(): void {
    const running = this.pending;
    this.pending = undefined;
    running?.abort();
  }

  private remember(key: string, result: Result): void {
    this.cache.delete(key);
    this.cache.set(key, result);
    if (this.cache.size > CACHE_MAX_ENTRIES) {
      this.cache.delete(this.cache.keys().next().value!);
    }
  }
}

/** How bad the reported problems are, and a count of them such as "1 error, 2 warnings". */
export function describeProblems(diagnostics: readonly { severity: "error" | "warning" }[]): {
  level: "none" | "warning" | "error";
  text: string;
} {
  const errors = diagnostics.filter((d) => d.severity === "error").length;
  const warnings = diagnostics.length - errors;
  const count = (n: number, noun: string) => (n === 0 ? [] : [`${n} ${noun}${n === 1 ? "" : "s"}`]);
  return {
    level: errors > 0 ? "error" : warnings > 0 ? "warning" : "none",
    text: [...count(errors, "error"), ...count(warnings, "warning")].join(", "),
  };
}
