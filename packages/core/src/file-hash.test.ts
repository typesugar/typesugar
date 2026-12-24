import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hashFileOnDisk } from "./file-hash.js";

const reads = vi.hoisted(() => ({ count: 0 }));
vi.mock("fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs")>();
  return {
    ...actual,
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      reads.count++;
      return actual.readFileSync(...args);
    },
  };
});

describe("hashFileOnDisk", () => {
  let file: string;
  beforeEach(() => {
    file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "file-hash-")), "schema.txt");
    fs.writeFileSync(file, "one");
    reads.count = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
    fs.rmSync(path.dirname(file), { recursive: true });
  });
  const later = () => vi.useFakeTimers({ now: Date.now() + 60_000, toFake: ["Date"] });

  it("reads an unchanged file once", () => {
    later();
    const hash = hashFileOnDisk(file);
    for (let i = 0; i < 100; i++) expect(hashFileOnDisk(file)).toBe(hash);
    expect(reads.count).toBe(1);
  });

  it("reads again after a write of the same size", () => {
    later();
    const hash = hashFileOnDisk(file);
    fs.writeFileSync(file, "two");
    expect(hashFileOnDisk(file)).not.toBe(hash);
  });

  it("does not trust the stat of a file that was only just written", () => {
    hashFileOnDisk(file);
    hashFileOnDisk(file);
    expect(reads.count).toBe(2);
  });

  it("is undefined for a missing file, and the hash once it exists", () => {
    const missing = file + ".new";
    expect(hashFileOnDisk(missing)).toBeUndefined();
    fs.writeFileSync(missing, "one");
    expect(hashFileOnDisk(missing)).toBe(hashFileOnDisk(file));
  });
});
