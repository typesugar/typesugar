/**
 * Content hash of a file on disk, without reading an unchanged file again.
 *
 * Every incremental check asks for the hash of every file a macro read, once
 * per file that read it, and a schema can be many megabytes (PEP-067). The
 * last hash is kept with the file's stat and returned while the stat is the
 * same.
 *
 * A write that lands within the file system's timestamp granularity of the
 * read could leave the stat unchanged, so a hash is only reused once the file
 * had been left alone for `SETTLED_MS` when it was read (git's "racy" index
 * entries are handled the same way).
 */

import * as crypto from "crypto";
import * as fs from "fs";

const SETTLED_MS = 2000;

interface HashedFile {
  /** Undefined while the file was changed too recently to trust its stat. */
  stamp: string | undefined;
  hash: string;
}

const hashedFiles = new Map<string, HashedFile>();

/**
 * What the file system says of a file, which differs once it has been written.
 * Undefined where that proves nothing: the file is missing, or was written so
 * recently that another write could leave the same stat. Take it before a read,
 * so that a write in between changes what the next call returns.
 */
export function settledFileStamp(fileName: string): string | undefined {
  const stat = fs.statSync(fileName, { throwIfNoEntry: false });
  // ctime too: a tool can restore mtime, and no write leaves ctime alone.
  if (!stat || Date.now() - Math.max(stat.mtimeMs, stat.ctimeMs) < SETTLED_MS) return undefined;
  return `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}

/** The sha1 of the file's bytes, or undefined if it can't be read. */
export function hashFileOnDisk(fileName: string): string | undefined {
  try {
    const stamp = settledFileStamp(fileName);
    const known = hashedFiles.get(fileName);
    if (stamp !== undefined && known?.stamp === stamp) return known.hash;

    const hash = crypto.createHash("sha1").update(fs.readFileSync(fileName)).digest("hex");
    hashedFiles.set(fileName, { stamp, hash });
    return hash;
  } catch {
    hashedFiles.delete(fileName);
    return undefined;
  }
}
