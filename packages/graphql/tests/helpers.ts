import * as fs from "node:fs";
import * as path from "node:path";
import * as ts from "typescript";
import { TransformationPipeline } from "@typesugar/transformer";

export const SCHEMA = `
scalar DateTime
scalar URI

interface Node { id: ID! }
interface Actor { login: String!  url: URI! }

type Query {
  viewer: User!
  repository(owner: String!, name: String!): Repository
  node(id: ID!): Node
  search(text: String!, first: Int = 10): [SearchResult!]!
}
type Mutation { addStar(input: AddStarInput!): Repository }

type User implements Node & Actor { id: ID!  login: String!  url: URI!  name: String  createdAt: DateTime! }
type Bot implements Node & Actor { id: ID!  login: String!  url: URI! }
type Repository implements Node {
  id: ID!  name: String!  stars: Int!  owner: Actor!  visibility: Visibility!  topics: [String!]
  issues(filter: IssueFilter): [Issue]!
}
type Issue implements Node { id: ID!  title: String!  author: Actor }
union SearchResult = Repository | User

interface WithNode { target: Node }
interface WithUser { target: User }
type Pin implements WithNode & WithUser { target: User! }
interface Unused { id: ID! }
extend type Query { pin: Pin  unused: Unused }
enum Visibility { PUBLIC PRIVATE }
input AddStarInput { repositoryId: ID!  note: String  at: DateTime  weight: Int! = 1 }
input IssueFilter { title: String  labels: [String!]  and: [IssueFilter!]  since: DateTime }
`;

/** Parsed `lib.*.d.ts` and `node_modules` files, which every test program shares. */
const libraries = new Map<string, ts.SourceFile>();

/**
 * A project on disk, inside this package so `@typesugar/graphql` resolves as it
 * would for a user. The transform, the config lookup and the cache read real files.
 */
export class TestProject {
  readonly directory: string;

  constructor(files: Record<string, string> = {}) {
    this.directory = fs.mkdtempSync(path.join(__dirname, "__project_"));
    // The project is its own repository, so the search for a config stops here.
    fs.mkdirSync(path.join(this.directory, ".git"));
    const defaults = { "schema.graphql": SCHEMA, ".graphqlrc.yml": "schema: schema.graphql\n" };
    for (const [name, text] of Object.entries({ ...defaults, ...files })) this.write(name, text);
  }

  path(name: string): string {
    return path.join(this.directory, name);
  }

  write(name: string, text: string): string {
    fs.mkdirSync(path.dirname(this.path(name)), { recursive: true });
    fs.writeFileSync(this.path(name), text);
    return this.path(name);
  }

  remove(name: string): void {
    fs.rmSync(this.path(name));
  }

  dispose(): void {
    fs.rmSync(this.directory, { recursive: true, force: true });
  }

  readonly options: ts.CompilerOptions = {
    jsx: ts.JsxEmit.ReactJSX,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    types: [],
  };

  pipeline(...names: string[]): TransformationPipeline {
    return new TransformationPipeline(
      this.options,
      names.map((name) => this.path(name)),
      { transformerConfig: { cacheDir: false }, cacheDir: false, diskCache: false }
    );
  }

  /** Expand `names` and return each one's code and diagnostics. */
  expand(...names: string[]) {
    const pipeline = this.pipeline(...names);
    return names.map((name) => pipeline.transform(this.path(name)));
  }

  /** Type errors of the expanded files. */
  typeErrors(...names: string[]): string[] {
    return [...this.errorsByFile(...names).values()].flat();
  }

  /** For each file, the errors of its macros and the type errors of its expansion. */
  errorsByFile(...names: string[]): Map<string, string[]> {
    const results = this.expand(...names);
    const expanded = new Map(results.map((result, i) => [this.path(names[i]), result.code]));
    const host = ts.createCompilerHost(this.options);
    const { getSourceFile } = host;
    host.getSourceFile = (file, version, ...rest) => {
      const text = expanded.get(file);
      if (text !== undefined) return ts.createSourceFile(file, text, version, true);
      let library = libraries.get(file);
      if (!library) {
        library = getSourceFile(file, version, ...rest);
        if (library && !file.startsWith(this.directory)) libraries.set(file, library);
      }
      return library;
    };
    const program = ts.createProgram([...expanded.keys()], this.options, host);
    return new Map(
      names.map((name, i) => [
        name,
        [
          ...results[i].diagnostics.filter((d) => d.severity === "error").map((d) => d.message),
          ...ts
            .getPreEmitDiagnostics(program, program.getSourceFile(this.path(name)))
            .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")),
        ],
      ])
    );
  }
}

/** The source text each diagnostic covers, with its message. */
export function reported(
  source: string,
  result: { diagnostics: readonly { start: number; length: number; message: string }[] }
): { at: string; message: string }[] {
  return result.diagnostics.map((d) => ({
    at: source.slice(d.start, d.start + d.length),
    message: d.message.replace(/^\[typesugar\] /, ""),
  }));
}
