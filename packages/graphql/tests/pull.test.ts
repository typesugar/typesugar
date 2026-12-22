/** `typesugar schema pull graphql` against a real HTTP server. */

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import * as path from "node:path";
import { buildSchema, graphql, NoSchemaIntrospectionCustomRule, parse, validate } from "graphql";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pull } from "../src/pull.js";
import { SCHEMA, TestProject } from "./helpers.js";

const cli = path.resolve(__dirname, "../../transformer/dist/cli.js");
const hasBuild = fs.existsSync(cli) && fs.existsSync(path.resolve(__dirname, "../dist/pull.cjs"));

let project: TestProject;
let server: Server;
let url: string;
/** Answers a request; each test can replace it. */
let answer: (query: string, request: IncomingMessage, response: ServerResponse) => unknown;
let printed: string[];

beforeEach(async () => {
  project = new TestProject();
  const schema = buildSchema(SCHEMA);
  answer = (query) => graphql({ schema, source: query });
  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", async () => {
      const result = await answer(body && JSON.parse(body).query, request, response);
      if (!response.writableEnded) response.end(JSON.stringify(result));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/graphql`;
  printed = [];
  vi.spyOn(console, "log").mockImplementation((text) => void printed.push(text));
});
afterEach(async () => {
  vi.restoreAllMocks();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  project.dispose();
});

const read = (name: string) => fs.readFileSync(project.path(name), "utf-8");

describe("schema pull graphql", () => {
  it("writes a schema that gql types queries with", async () => {
    project.write(".graphqlrc.yml", "schema: schemas/pulled.graphql\n");
    await pull(["--url", url, "--out", project.path("schemas/pulled.graphql")]);
    expect(printed.join()).toContain("Wrote");

    project.write(
      "a.ts",
      `import { gql } from "@typesugar/graphql";\n` +
        "const Q = gql`{ viewer { login } }`;\n" +
        `declare const result: NonNullable<ReturnType<NonNullable<(typeof Q)["__apiType"]>>>;\n` +
        `export const login: number = result.viewer.login;\n`
    );
    expect(project.typeErrors("a.ts")).toEqual([
      "Type 'string' is not assignable to type 'number'.",
    ]);
  });

  it("leaves the file alone when the schema is the same, and says when it changed", async () => {
    const out = project.path("schema.graphql");
    await pull(["--url", url, "--out", out]);
    const { mtimeMs } = fs.statSync(out);
    await pull(["--url", url, "--out", out]);
    expect(fs.statSync(out).mtimeMs).toBe(mtimeMs);

    const next = buildSchema("type Query { b: Int a: Int }");
    answer = (query) => graphql({ schema: next, source: query });
    await pull(["--url", url, "--out", out]);
    // Sorted, so the order a server lists its fields in makes no diff.
    expect(read("schema.graphql")).toBe("type Query {\n  a: Int\n  b: Int\n}\n");
    expect(printed.map((line) => line.split(" ")[0])).toEqual(["Updated", out, "Updated"]);
    expect(fs.readdirSync(project.directory).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("sends the headers", async () => {
    let seen: IncomingMessage["headers"] = {};
    const working = answer;
    answer = (query, request, response) => {
      seen = request.headers;
      return working(query, request, response);
    };
    await pull(["--url", url, "-o", project.path("s.graphql"), "-H", "Authorization: Bearer a:b"]);
    expect(seen.authorization).toBe("Bearer a:b");
  });

  it("asks an older server again without the newer options", async () => {
    const working = answer;
    answer = (query, request, response) =>
      query.includes("isOneOf")
        ? { errors: [{ message: 'Cannot query field "isOneOf" on type "__Type".' }] }
        : working(query, request, response);
    await pull(["--url", url, "--out", project.path("old.graphql")]);
    expect(read("old.graphql")).toContain("type Query");
  });

  it("explains a server that refuses introspection, and keeps the old file", async () => {
    const schema = buildSchema(SCHEMA);
    answer = (query) => ({
      errors: validate(schema, parse(query), [NoSchemaIntrospectionCustomRule]).slice(0, 1),
    });
    const before = read("schema.graphql");
    const pulling = pull(["--url", url, "--out", project.path("schema.graphql")]);
    await expect(pulling).rejects.toThrow(/didn't return its schema: GraphQL introspection/);
    expect(read("schema.graphql")).toBe(before);
  });

  it("doesn't follow a redirect, which would pass the headers on", async () => {
    let requests = 0;
    answer = (_query, _request, response) => {
      requests++;
      response.writeHead(307, { location: "https://elsewhere.example/graphql" }).end();
    };
    await expect(pull(["--url", url])).rejects.toThrow(
      "redirects to https://elsewhere.example/graphql"
    );
    expect(requests).toBe(1);
  });

  it.each([
    [["--url", "file:///etc/passwd"], "must be an http or https URL"],
    [["--url", "https://me:secret@example.com"], "can't hold a user name or password"],
    [["--url", "https://example.com", "--out", "schema.json"], "--out must name"],
    [["--url", "https://example.com", "--header", "secret"], '--header must look like "Name'],
    [[], "--url is missing"],
  ])("rejects %j", async (args, message) => {
    const error = await pull(args).catch((e: Error) => e);
    expect((error as Error).message).toContain(message);
    expect((error as Error).message).not.toContain("secret");
  });
});

describe.skipIf(!hasBuild)("the typesugar command", () => {
  const run = (...args: string[]) =>
    new Promise<{ code: number | null; output: string }>((resolve) => {
      const child = spawn(process.execPath, [cli, "schema", ...args], { cwd: project.directory });
      let output = "";
      child.stdout.on("data", (data) => (output += data));
      child.stderr.on("data", (data) => (output += data));
      child.on("close", (code) => resolve({ code, output }));
    });

  it("runs the provider's pull and reports its exit code", async () => {
    const [ok, unreachable, unknown, help] = await Promise.all([
      run("pull", "graphql", "--url", url, "--out", "cli.graphql"),
      run("pull", "graphql", "--url", "http://127.0.0.1:1/"),
      run("pull", "nothing"),
      run("pull", "graphql", "--help"),
    ]);
    expect(ok).toEqual({ code: 0, output: expect.stringContaining("Wrote cli.graphql") });
    expect(read("cli.graphql")).toContain("type Query");
    expect(unreachable).toEqual({
      code: 1,
      output: expect.stringMatching(/^Can't reach 127\.0\.0\.1:1: .+\n$/),
    });
    expect(unknown.code).toBe(1);
    expect(unknown.output).toContain("Can't find @typesugar/nothing/pull");
    expect(help).toEqual({ code: 0, output: expect.stringContaining("--url <endpoint>") });
  }, 30_000);
});
