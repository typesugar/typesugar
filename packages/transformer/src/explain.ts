/**
 * `typesugar explain <code>`: the error catalogue in the terminal. Reads only
 * what the package ships, so it works offline.
 */

import { DIAGNOSTIC_CATALOG, type DiagnosticDescriptor } from "@typesugar/core";
import { JSON_SCHEMA_VERSION, writeStdout } from "./json-output.js";

/** `9001`, `TS9001` or `ts9001` → 9001. */
export function parseErrorCode(text: string): number | undefined {
  const digits = text.toUpperCase().startsWith("TS") ? text.slice(2) : text;
  const code = Number(digits);
  return digits !== "" && Number.isInteger(code) && code > 0 ? code : undefined;
}

/** A catalogue text with its placeholders, such as `{typeclass}`, readable on their own. */
function withoutPlaceholders(template: string): string {
  return template.replace(/\{(\w+)\}/g, "<$1>");
}

function entryJson(d: DiagnosticDescriptor) {
  return {
    code: `TS${d.code}`,
    severity: d.severity,
    category: d.category,
    message: withoutPlaceholders(d.messageTemplate),
    explanation: withoutPlaceholders(d.explanation),
    documentationUrl: d.seeAlso ?? null,
  };
}

const HELP = `
USAGE:
  typesugar explain [code] [--json]

Print what a typesugar error code means and how to fix it (TS9001 or 9001).
Without a code, list every code. Needs no network and no project.
`;

/** Returns the exit code. */
export function runExplain(args: readonly string[]): number {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(HELP);
    return 0;
  }
  const json = args.includes("--json") || args.includes("--format=json");
  const names = args.filter((a) => !a.startsWith("-"));
  const print = (value: unknown) => writeStdout(JSON.stringify(value, null, 2) + "\n");

  if (names.length === 0) {
    const entries = [...DIAGNOSTIC_CATALOG.values()].sort((a, b) => a.code - b.code);
    if (json) {
      print({
        schemaVersion: JSON_SCHEMA_VERSION,
        command: "explain",
        entries: entries.map(entryJson),
      });
    } else {
      for (const d of entries)
        console.log(
          `TS${d.code}  ${d.severity.padEnd(7)}  ${withoutPlaceholders(d.messageTemplate)}`
        );
    }
    return 0;
  }

  const entries: DiagnosticDescriptor[] = [];
  let unknown = false;
  for (const name of names) {
    const code = parseErrorCode(name);
    const entry = code === undefined ? undefined : DIAGNOSTIC_CATALOG.get(code);
    if (entry) {
      entries.push(entry);
      continue;
    }
    unknown = true;
    console.error(
      `No typesugar error ${name}. \`typesugar explain\` lists them; other TS codes are TypeScript's own.`
    );
  }
  if (json) {
    print({
      schemaVersion: JSON_SCHEMA_VERSION,
      command: "explain",
      entries: entries.map(entryJson),
    });
  } else {
    console.log(
      entries
        .map((d) =>
          [
            `TS${d.code} (${d.severity}, ${d.category})`,
            withoutPlaceholders(d.messageTemplate),
            "",
            withoutPlaceholders(d.explanation).trim(),
            ...(d.seeAlso ? ["", `See ${d.seeAlso}`] : []),
          ].join("\n")
        )
        .join("\n\n")
    );
  }
  return unknown ? 1 : 0;
}
