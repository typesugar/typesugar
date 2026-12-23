/**
 * The parts of the VS Code API that `src/extension.ts` uses, with no behaviour
 * beyond what its tests read. Tests spy on or replace the rest.
 */

export class Position {
  constructor(
    public readonly line: number,
    public readonly character: number
  ) {}
}

export class Selection {
  constructor(
    public readonly anchor: Position,
    public readonly active: Position
  ) {}
}

export class Uri {
  private constructor(
    readonly scheme: string,
    readonly path: string
  ) {}

  get fsPath(): string {
    return this.path;
  }

  static file(path: string): Uri {
    return new Uri("file", path);
  }

  static from(parts: { scheme: string; path: string }): Uri {
    return new Uri(parts.scheme, parts.path);
  }

  toString(): string {
    return `${this.scheme}:${encodeURI(this.path).replace(/#/g, "%23")}`;
  }
}

const disposable = { dispose() {} };

let trusted = true;

export const workspace = {
  get isTrusted(): boolean {
    return trusted;
  },
  /** Test helper: set workspace trust */
  _setTrusted(value: boolean): void {
    trusted = value;
  },
  getConfiguration: (_section?: string) => ({ get: (_key: string): unknown => undefined }),
  onDidChangeConfiguration: (_listener: (e: unknown) => void) => disposable,
  onDidGrantWorkspaceTrust: (_listener: () => void) => disposable,
  registerTextDocumentContentProvider: (_scheme: string, _provider: unknown) => disposable,
  openTextDocument: async (uri: Uri): Promise<unknown> => ({ uri }),
};

export const window = {
  createOutputChannel: (_name: string) => ({ appendLine(_line: string) {}, dispose() {} }),
  showInformationMessage: async (_message: string): Promise<undefined> => undefined,
  showErrorMessage: async (_message: string): Promise<undefined> => undefined,
  showTextDocument: async (_doc: unknown, _options?: unknown): Promise<undefined> => undefined,
  get activeTextEditor(): unknown {
    return undefined;
  },
};

export const commands = {
  registerCommand: (_id: string, _callback: (...args: unknown[]) => unknown) => disposable,
  executeCommand: async (_id: string, ..._args: unknown[]): Promise<unknown> => undefined,
};

export const extensions = {
  getExtension: (_id: string): unknown => undefined,
};

export enum ViewColumn {
  Beside = -2,
}

/** A one-line-per-`\n` document: enough for the cursor offset the commands send. */
export function createMockTextDocument(content: string, fileName: string) {
  return {
    uri: Uri.file(fileName),
    fileName,
    offsetAt(position: Position): number {
      const before = content.split("\n").slice(0, position.line);
      return before.reduce((sum, line) => sum + line.length + 1, 0) + position.character;
    },
  };
}
