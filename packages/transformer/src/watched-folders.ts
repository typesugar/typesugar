import * as path from "path";
import * as ts from "typescript";
import { isWithinDirectory } from "@typesugar/core";

interface WatchedFolder {
  readonly directory: string;
  readonly callback: ts.DirectoryWatcherCallback;
  readonly isRecursive: boolean;
}

/**
 * `system`, with which a folder is listed again when a file in it is gone, or is back, whatever the
 * folder's own watcher says.
 *
 * TypeScript lists a folder's files again when that watcher says that something in it came or went,
 * and until then has an error, TS6053, for a file that its own watcher said is gone. macOS can lose
 * what the folder's has to say, while others begin or stop. So a file's says it to both.
 */
export function listingFoldersAgain(
  system: ts.System,
  canonical: (fileName: string) => string
): ts.System {
  const folders = new Set<WatchedFolder>();
  const watchedFiles = new Set<string>();
  const listAgain = (fileName: string): void => {
    for (const { directory, callback, isRecursive } of [...folders]) {
      const isIts = isRecursive
        ? isWithinDirectory(directory, fileName)
        : canonical(path.dirname(fileName)) === canonical(directory);
      if (isIts) callback(directory);
    }
  };

  // Nothing watches a file that is gone, but the folder it was in. So look whether it is back, too.
  // Not with `fs.watchFile`, which says nothing about a file that is back before it starts.
  const gone = new Map<string, string>();
  let lookingForGone: NodeJS.Timeout | undefined;
  const lookForGone = (): void => {
    for (const [key, fileName] of gone) {
      if (!system.fileExists(fileName)) continue;
      gone.delete(key);
      if (!watchedFiles.has(key)) listAgain(fileName);
    }
    if (gone.size > 0) return;
    clearInterval(lookingForGone);
    lookingForGone = undefined;
  };

  return {
    ...system,
    watchDirectory(directory, callback, recursive, options) {
      const folder = { directory, callback, isRecursive: recursive === true };
      folders.add(folder);
      const watcher = system.watchDirectory!(directory, callback, recursive, options);
      return {
        close() {
          folders.delete(folder);
          watcher.close();
        },
      };
    },
    watchFile(fileName, callback, pollingInterval, options) {
      const key = canonical(fileName);
      watchedFiles.add(key);
      const onChange: ts.FileWatcherCallback = (name, kind, ...rest) => {
        callback(name, kind, ...rest);
        if (kind !== ts.FileWatcherEventKind.Deleted) return;
        listAgain(name);
        gone.set(canonical(name), name);
        lookingForGone ??= setInterval(lookForGone, 500);
      };
      const watcher = system.watchFile!(fileName, onChange, pollingInterval, options);
      return {
        close() {
          watchedFiles.delete(key);
          watcher.close();
        },
      };
    },
  };
}
