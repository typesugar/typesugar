/**
 * End-to-end tests for the `stateMachine` tagged-template macro: run the real
 * transformer over a source file, then execute the emitted code. Every
 * transform builds a program, so the cases share two: one source whose machines
 * are all valid, and one whose machines are all at fault.
 */
import { beforeAll, describe, it, expect } from "vitest";
import * as path from "path";
import * as ts from "typescript";
import "../macros.js";
import * as graphRuntime from "../index.js";
// @ts-ignore -- the transformer is not a dependency of this package; load its built pipeline directly
import { transformCode } from "../../../transformer/dist/pipeline.js";

const FILE = path.resolve(__dirname, "../../__sm_macro_input.ts");

const SM_DSL = `
  @initial Idle
  @terminal Done
  Idle --start--> Running
  Running --stop--> Done
`;

function transform(src: string): { code: string; diagnostics: string[] } {
  const r = transformCode(src, { fileName: FILE, strictOutput: true });
  return {
    code: r.code,
    diagnostics: (r.diagnostics ?? []).map((d: any) => String(d.message ?? d.messageText)),
  };
}

function run(code: string): Record<string, any> {
  const js = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} as Record<string, any> };
  const req = (id: string) => {
    if (id === "@typesugar/graph") return graphRuntime;
    throw new Error("unexpected require: " + id);
  };
  new Function("require", "module", "exports", js)(req, mod, mod.exports);
  return mod.exports;
}

describe("stateMachine macro: valid machines", () => {
  const names = Array.from({ length: 12 }, (_, i) => "S" + i);
  const dense = names.flatMap((a) =>
    names.filter((b) => b !== a).map((b) => `  ${a} --to${b}--> ${b}`)
  );
  let result: { code: string; diagnostics: string[] };
  let out: Record<string, any>;
  let elapsed: number;

  beforeAll(() => {
    const t0 = Date.now();
    result = transform(`import { stateMachine } from "@typesugar/graph";
const IDLE = "Idle";
const NAMES = { done: "Done" } as const;
enum Start { State = "Idle" }
class Names { static readonly IDLE = "Idle"; }
const GROUPS = { end: { done: NAMES.done } } as const;
const ANNOTATED: { start: "start" } = { start: "start" };
const ALIAS = IDLE;

export const plain = stateMachine\`${SM_DSL}\`;
export const next = plain.create().transition("start");
const nextState: "Idle" | "Running" | "Done" = next.current;
export { nextState };

export const literal = stateMachine\`
  @initial \${"Idle"}
  @terminal Done
  Idle --start--> Done
\`;
export const fromConst = stateMachine\`
  @initial \${IDLE}
  @terminal \${NAMES.done}
  \${IDLE} --start--> \${NAMES.done}
\`;
export const fromAlias = stateMachine\`
  @terminal Done
  \${ALIAS} --start--> Done
\`;
export const fromEnum = stateMachine\`
  @initial \${Start.State}
  @terminal \${GROUPS.end.done}
  \${Names.IDLE} --\${ANNOTATED.start}--> Done
\`;
export const typed = stateMachine<"Idle" | "Running" | "Done", "start" | "stop">\`${SM_DSL}\`;
export const narrowed = typed.create<"Idle", "start">().current;
export const dense = stateMachine\`
  @initial S0
${dense.join("\n")}
\`;
`);
    elapsed = Date.now() - t0;
    out = run(result.code);
  });

  it("expand with no diagnostics, output types included", () => {
    expect(result.diagnostics).toEqual([]);
    expect(result.code).not.toContain("stateMachine`");
    expect(result.code).toMatch(/#__PURE__\*\/\s*__typesugar_createStateMachine/);
  });

  it("run", () => {
    expect(out.plain.create().current).toBe("Idle");
    expect(out.nextState).toBe("Running");
    expect(out.typed.create().transition("start").current).toBe("Running");
    expect(out.narrowed).toBe("Idle");
  });

  it("verifies literal and const interpolations at build time, by value", () => {
    expect(result.code).not.toContain("__typesugar_stateMachineRuntime");
    expect(out.literal.initial).toBe("Idle");
    expect(out.fromConst.states).toEqual(["Idle", "Done"]);
    expect(out.fromConst.initial).toBe("Idle");
    expect(out.fromAlias.initial).toBe("Idle");
    expect(out.fromEnum.initial).toBe("Idle");
  });

  it("expands a fully connected 12-state machine without enumerating its cycles", () => {
    expect(out.dense.states).toHaveLength(12);
    expect(elapsed).toBeLessThan(60_000);
  });
});

describe("stateMachine macro: faulty and unverifiable machines", () => {
  let all: string;
  let out: Record<string, any>;

  beforeAll(() => {
    const { code, diagnostics } = transform(`import { stateMachine } from "@typesugar/graph";
export const orphan = stateMachine\`
  @initial A
  @terminal B
  A --go--> B
  Orphan --x--> B
\`;
export const stuck = stateMachine\`
  @initial A
  A --go--> Stuck
\`;
export const twoWays = stateMachine\`
  @initial A
  @terminal B, C
  A --go--> B
  A --go--> C
\`;
export const trapped = stateMachine\`
  @initial A
  @terminal Done
  A --finish--> Done
  A --go--> Spin
  Spin --again--> Spin
\`;
export const typo = stateMachine\`
  @initial A
  @terminal B, Bee
  A --go--> B
\`;
export const mistyped = stateMachine<"Idle" | "Running", "start" | "stop" | "pause">\`${SM_DSL}\`;
const good = stateMachine\`${SM_DSL}\`;
export const unknownEvent = () => good.create().transition("nope");

const HIDDEN = "Hidden";
export const constOrphan = stateMachine\`
  @initial A
  @terminal B
  A --go--> B
  \${HIDDEN} --x--> B
\`;

const first: string = "Idle";
export const dynamic = stateMachine<"Idle" | "Done", "start">\`
  @initial \${first}
  @terminal Done
  Idle --start--> Done
\`;
const dynamicState: "Idle" | "Done" = dynamic.create().current;
export { dynamicState };

let current: "Idle" | "Running" = "Idle";
const advance = () => { current = "Running"; };
advance();
export const reassigned = stateMachine\`
  @initial \${current}
  @terminal Done
  Idle --start--> Running
  Running --stop--> Done
\`;

const box: { state: "Idle" | "Running" } = { state: "Idle" };
box.state = "Idle";
const mutate = (b: { state: "Idle" | "Running" }) => { b.state = "Running"; };
mutate(box);
export const mutated = stateMachine\`
  @initial \${box.state}
  @terminal Done
  Idle --start--> Running
  Running --stop--> Done
\`;

const view: { readonly state: "Idle" | "Running" } = box;
box.state = "Idle";
const viewed = () => {
  if (view.state !== "Idle") throw new Error("setup");
  mutate(box);
  return stateMachine\`
    @initial \${view.state}
    @terminal Done
    Idle --start--> Running
    Running --stop--> Done
  \`;
};
export const viewedInitial = viewed().initial;

type Boxed = { state: "Idle" } | { state: "Running" };
const outer: { inner: Boxed } = { inner: { state: "Idle" } };
const advanceInner = () => { outer.inner = { state: "Running" }; };
outer.inner = { state: "Idle" };
advanceInner();
export const receiver = stateMachine\`
  @initial \${outer.inner.state}
  @terminal Done
  Idle --start--> Running
  Running --stop--> Done
\`;

current = "Idle";
advance();
const inferred = current;
const holder = { state: current };
export const copied = stateMachine\`
  @initial \${inferred}
  @terminal Done
  Idle --start--> Running
  Running --stop--> Done
\`;
export const held = stateMachine\`
  @initial \${holder.state}
  @terminal Done
  Idle --start--> Running
  Running --stop--> Done
\`;

const missing: { state: "Idle" } | undefined = [{ state: "Idle" as const }][1];
export const optional = () => stateMachine\`
  @initial \${missing?.state}
  @terminal Done
  Idle --start--> Done
\`;

export let loads = 0;
const load = (): { readonly name: "Idle" } => { loads++; return { name: "Idle" }; };
export const loaded = stateMachine\`
  @initial \${load().name}
  @terminal Done
  Idle --start--> Done
\`;
`);
    all = diagnostics.join("\n");
    out = run(code);
  });

  it("reports unreachable states, dead ends and nondeterminism", () => {
    expect(all).toMatch(/Unreachable states detected: Orphan\./);
    expect(all).toMatch(/Dead-end states detected: Stuck\./);
    expect(all).toMatch(/State "A" on event "go" → \[B, C\]/);
  });

  it("reports trapped states and names no transition uses", () => {
    expect(all).toMatch(/Trapped states detected: Spin\./);
    expect(all).toMatch(/Unknown states: Bee\./);
  });

  it("verifies a machine whose names come from a const", () => {
    expect(all).toMatch(/Unreachable states detected: Hidden\./);
  });

  it("reports type arguments that disagree with the DSL", () => {
    expect(all).toMatch(/states.*missing.*Done/);
    expect(all).toMatch(/events.*not in the definition.*pause/);
  });

  it("types the emitted instance with the DSL's literal unions", () => {
    expect(all).toMatch(/strictOutput.*"nope".*not assignable/);
  });

  it("warns when an interpolation hides the machine, and keeps the type arguments", () => {
    expect(all.match(/not verified at build time/g)).toHaveLength(9);
    expect(all).not.toMatch(/Type 'string' is not assignable/);
    expect(out.dynamic.states).toEqual(["Idle", "Done"]);
    expect(out.dynamicState).toBe("Idle");
  });

  it("reads a value that can change, or that a call returns, at run time", () => {
    expect(out.reassigned.initial).toBe("Running");
    expect(out.mutated.initial).toBe("Running");
    expect(out.viewedInitial).toBe("Running");
    expect(out.receiver.initial).toBe("Running");
    expect(out.copied.initial).toBe("Running");
    expect(out.held.initial).toBe("Running");
    expect(out.optional().initial).toBe("undefined");
    expect([out.loaded.initial, out.loads]).toEqual(["Idle", 1]);
  });
});

/** Type-check SOURCE (not output) against the package's own src. */
function typecheckSource(code: string): string[] {
  const file = path.resolve(__dirname, "__sm_typecheck_input.ts");
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const origGet = host.getSourceFile.bind(host);
  host.getSourceFile = (f, lang, ...rest) =>
    f === file ? ts.createSourceFile(f, code, lang, true) : origGet(f, lang, ...rest);
  const origExists = host.fileExists.bind(host);
  host.fileExists = (f) => f === file || origExists(f);
  const program = ts.createProgram([file], options, host);
  const sf = program.getSourceFile(file)!;
  return program
    .getSemanticDiagnostics(sf)
    .map((d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
}

describe("stateMachine: types in the source", () => {
  it("explicit tag type arguments make the SOURCE type-check precisely", () => {
    const diags = typecheckSource(`import { stateMachine } from "../index.js";
const m = stateMachine<"Idle" | "Running" | "Done", "start" | "stop">\`${SM_DSL}\`;
const ok = m.create().transition("start");
// @ts-expect-error -- not an event of this machine
m.create().transition("nope");
const cur: "Idle" | "Running" | "Done" = ok.current;
void cur;
`);
    expect(diags).toEqual([]);
  });
});
