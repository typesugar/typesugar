/**
 * What the project's files say to files that don't import them (PEP-075).
 *
 * A file can rest on another without an import between them: one that declares a
 * global type, or that imports a package which does. A kept result names such files
 * as they were when it was made, but not one that starts to do so later. So this looks
 * at every file of the project, and what it finds is part of every result's record. So is
 * what is installed for the folders they are in: a linked package has its own.
 *
 * It needs no `ts.Program`: a run in which nothing changed makes none. What a file
 * says is kept with the hash of its text, so only a new or changed one is parsed.
 */

import * as path from "path";
import * as ts from "typescript";
import {
  installedFor,
  isInstalled,
  shortHash,
  type LeadsTo,
  type ProjectState,
} from "./result-record.js";
import { declaresForOthers } from "@typesugar/core";

/** What one file says, apart from its code. Plain data: it is stored as JSON. */
export interface FileFacts {
  readonly hash: string;
  /** How a `.ts` file here is read, which its package says: it decides where its imports lead. */
  readonly format: ts.ResolutionMode | null;
  readonly declaresForOthers: boolean;
  readonly imports: ReadonlyArray<readonly [specifier: string, mode: ts.ResolutionMode]>;
  /** The files that `/// <reference path>` names. */
  readonly references: readonly string[];
  /** The names in `/// <reference types>` and `/// <reference lib>`. */
  readonly libraries: readonly string[];
}

/** What {@link ProjectFiles} needs to know of the files. */
export interface ProjectHost {
  /** The folder of the tsconfig. */
  readonly folder: string;
  /** The files that the project lists. */
  roots(): readonly string[];
  hashOf(file: string): string | undefined;
  /** The file, parsed as the Program would have it. */
  parse(file: string): ts.SourceFile | undefined;
  specifiersIn(file: ts.SourceFile): ReadonlyArray<{ text: string; mode: ts.ResolutionMode }>;
  readonly leadsTo: LeadsTo;
  formatOf(file: string): ts.ResolutionMode;
  /** The files of the packages that every file gets without naming them (`types`, `typeRoots`). */
  typesForAll(): readonly string[];
}

/** TypeScript only marks a CommonJS file as a module when it binds it, so by then it is known otherwise. */
const isCommonJs = (file: ts.SourceFile): boolean =>
  /\.[cm]?jsx?$/.test(file.fileName) &&
  /\b(?:require\s*\(|module\.exports|exports\.)/.test(file.text);

const isDeclarationFile = (file: string): boolean => /\.d\.(?:[^./\\]+\.)?[cm]?ts$/.test(file);

export class ProjectFiles {
  /** Where each file's imports lead, for the text with this hash. */
  private readonly targets = new Map<string, { hash: string; to: Array<string | null> }>();
  private current: ProjectState | undefined;
  /** The hash that each file had in {@link current}. */
  private readonly hashes = new Map<string, string>();

  /** @param facts - what is known of files, from this process or an earlier one; added to here */
  constructor(
    private readonly host: ProjectHost,
    private readonly facts: Map<string, FileFacts> = new Map()
  ) {}

  /** A file may have changed: look again. */
  forget(): void {
    this.current = undefined;
  }

  /** A file is found to have this hash. */
  note(file: string, hash: string): void {
    const known = this.hashes.get(file);
    if (known !== undefined && known !== hash) this.forget();
  }

  /** Is `file` one of them: listed, or imported by one that is? */
  has(file: string): boolean {
    this.state();
    return this.hashes.has(file);
  }

  state(): ProjectState {
    return (this.current ??= this.look());
  }

  private look(): ProjectState {
    const forAll = new Set<string>();
    const texts: string[] = [];
    const imported: string[] = [];
    const files = new Set(this.host.roots().map((file) => path.normalize(file)));
    const add = (file: string): void => {
      if (isInstalled(file)) forAll.add(`package ${file}`);
      else files.add(path.normalize(file));
    };
    this.host.typesForAll().forEach(add);
    this.hashes.clear();
    // A set takes in what is added while it is walked.
    for (const file of files) {
      const hash = this.host.hashOf(file);
      if (hash === undefined) continue;
      this.hashes.set(file, hash);
      texts.push(`${file} ${hash}`);
      if (file.endsWith(".json")) continue;
      const facts = this.factsOf(file, hash);
      if (!facts) continue;
      if (facts.declaresForOthers) forAll.add(`file ${file}`);
      for (const library of facts.libraries) forAll.add(`library ${library}`);
      for (const reference of facts.references) files.add(reference);
      const fromOutside = [...facts.libraries, ...facts.references.filter(isDeclarationFile)];
      this.targetsOf(file, facts).forEach((to, i) => {
        if (to === null) return;
        add(to);
        const [specifier] = facts.imports[i]!;
        const isOwnSource = /^[./]/.test(specifier) && !isDeclarationFile(to);
        if (!isOwnSource) fromOutside.push(`${specifier} ${to}`);
      });
      if (fromOutside.length > 0) imported.push([file, ...fromOutside].join("\n"));
    }
    // Those of another project that shares the cache folder stay.
    for (const known of this.facts.keys()) {
      if (!files.has(known) && !this.host.hashOf(known)) this.facts.delete(known);
    }
    return {
      forAll: shortHash([...forAll].sort().join("\n")),
      installed: shortHash(
        installedFor([this.host.folder, ...new Set([...files].map((f) => path.dirname(f)))])
          .sort()
          .join("\n")
      ),
      texts: shortHash(texts.sort().join("\n")),
      // A relative import brings in a file, which can be the source of a package that is linked.
      imports: shortHash([...files, ...imported].sort().join("\n")),
    };
  }

  private factsOf(file: string, hash: string): FileFacts | undefined {
    const known = this.facts.get(file);
    const format = this.host.formatOf(file) ?? null;
    if (known?.hash === hash && known.format === format) return known;
    const source = this.host.parse(file);
    if (!source) return undefined;
    const folder = path.dirname(file);
    const facts: FileFacts = {
      hash,
      format,
      declaresForOthers: declaresForOthers(source) && !isCommonJs(source),
      imports: this.host.specifiersIn(source).map(({ text, mode }) => [text, mode] as const),
      references: source.referencedFiles.map((r) => path.resolve(folder, r.fileName)),
      libraries: [...source.typeReferenceDirectives, ...source.libReferenceDirectives].map(
        (r) => r.fileName
      ),
    };
    this.facts.set(file, facts);
    return facts;
  }

  private targetsOf(file: string, { hash, imports }: FileFacts): readonly (string | null)[] {
    let known = this.targets.get(file);
    if (known?.hash !== hash) {
      known = { hash, to: imports.map(() => null) };
      this.targets.set(file, known);
    }
    const { to } = known;
    imports.forEach(([specifier, mode], i) => {
      // One that led nowhere may do so once a file is added.
      if (to[i] === null && !specifier.startsWith("node:")) {
        to[i] = this.host.leadsTo(file, specifier, mode ?? undefined);
      }
    });
    return to;
  }
}
