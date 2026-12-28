import { DomainError, type FileEntry } from "@forge/shared";
import type { BlobStore } from "../../lib/s3.ts";
import { requireFits } from "../files/limits.ts";

/** A turn's view of the project: the files it started from, plus its own changes in memory. */
export interface Changeset {
  list: () => { path: string; sizeBytes: number }[];
  /** Its size in bytes, or undefined if there is no such file. */
  sizeOf: (path: string) => number | undefined;
  read: (path: string) => Promise<string>;
  write: (path: string, content: string) => void;
  delete: (path: string) => void;
  /** Returns a function that takes back every change made after this. */
  mark: () => () => void;
  /** Stores new content, and returns the complete new tree, or null if nothing changed. */
  store: () => Promise<FileEntry[] | null>;
}

const notFound = () => new DomainError("NOT_FOUND", "File not found");

export function createChangeset(base: FileEntry[], blobs: BlobStore): Changeset {
  const original = new Map(base.map((file) => [file.path, file]));
  const kept = new Map(original);
  const staged = new Map<string, string>();

  const sizeOf = (path: string) => {
    const content = staged.get(path);
    return content === undefined ? kept.get(path)?.sizeBytes : Buffer.byteLength(content);
  };
  const paths = () => [...new Set([...kept.keys(), ...staged.keys()])].sort();

  /** The commit checks this too, but there it is too late for the model to correct it. */
  function requirePlace(path: string): void {
    for (const other of paths()) {
      if (other.startsWith(`${path}/`)) {
        throw new DomainError("VALIDATION_FAILED", `"${path}" is a folder`);
      }
      if (path.startsWith(`${other}/`)) {
        throw new DomainError("VALIDATION_FAILED", `"${other}" is a file, not a folder`);
      }
    }
  }

  return {
    list: () => paths().map((path) => ({ path, sizeBytes: sizeOf(path) ?? 0 })),
    sizeOf,

    async read(path) {
      const content = staged.get(path);
      if (content !== undefined) return content;
      const file = kept.get(path);
      if (!file) throw notFound();
      return (await blobs.get(file.sha256)).toString("utf8");
    },

    write(path, content) {
      requirePlace(path);
      const others = paths().filter((other) => other !== path).map((other) => ({ path: other, sizeBytes: sizeOf(other) ?? 0 }));
      requireFits([...others, { path, sizeBytes: Buffer.byteLength(content) }]);
      staged.set(path, content);
    },

    delete(path) {
      if (sizeOf(path) === undefined) throw notFound();
      staged.delete(path);
      kept.delete(path);
    },

    mark() {
      const [keptThen, stagedThen] = [[...kept], [...staged]];
      const reset = <Value>(map: Map<string, Value>, entries: [string, Value][]) => {
        map.clear();
        for (const [path, value] of entries) map.set(path, value);
      };
      return () => {
        reset(kept, keptThen);
        reset(staged, stagedThen);
      };
    },

    async store() {
      const written = await Promise.all(
        [...staged].map(async ([path, content]) => {
          const { sha256, sizeBytes } = await blobs.put(content);
          return { path, sha256, sizeBytes };
        }),
      );
      const files = [...kept.values()].filter(({ path }) => !staged.has(path)).concat(written);
      const isUnchanged =
        files.length === original.size &&
        files.every(({ path, sha256 }) => original.get(path)?.sha256 === sha256);
      return isUnchanged ? null : files;
    },
  };
}
