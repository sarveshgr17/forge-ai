import { type Zippable, zip } from "fflate";
import type { FileEntry } from "@forge/shared";
import type { BlobStore } from "../../lib/s3.ts";

const DOWNLOADS_AT_ONCE = 8;

/** A name that every system accepts as a file and as a folder. */
export function archiveName(projectName: string): string {
  const name = projectName
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return name === "" ? "app" : name;
}

/** All files of a snapshot in one folder. The limits of a project keep this small enough for memory. */
export async function createArchive(blobs: BlobStore, files: FileEntry[], folder: string): Promise<Buffer> {
  const contents: Zippable = {};
  const queue = files.values(); // shared, so each file is taken once
  await Promise.all(
    Array.from({ length: DOWNLOADS_AT_ONCE }, async () => {
      for (const { path, sha256 } of queue) contents[`${folder}/${path}`] = await blobs.get(sha256);
    }),
  );
  return new Promise((resolve, reject) => {
    zip(contents, { level: 6 }, (error, data) => {
      if (error) reject(error);
      else resolve(Buffer.from(data));
    });
  });
}
