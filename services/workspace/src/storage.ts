import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import { AppError, normalizePath } from "@forge/common";
import { and, eq } from "drizzle-orm";
import type { WorkspaceDb } from "./db/index.js";
import { projectFiles, projects } from "./db/schema.js";

export const MAX_FILE_BYTES = 204_800;

export interface StorageDeps {
  db: WorkspaceDb;
  s3: S3Client;
  bucket: string;
}

/**
 * Resolves the starter template directory from either src/ (tsx) or dist/ (built).
 * Note: Phase 7 Dockerfiles must copy services/workspace/template/ alongside dist/.
 */
export function resolveTemplateDir(): string {
  const candidates = [
    fileURLToPath(new URL("../template", import.meta.url)),
    fileURLToPath(new URL("../../template", import.meta.url)),
  ];
  for (const dir of candidates) {
    if (existsSync(join(dir, "package.json"))) {
      return dir;
    }
  }
  throw new Error(`Starter template directory not found (checked: ${candidates.join(", ")})`);
}

/**
 * Reads all starter template files into normalized path/content pairs.
 */
export function loadTemplateFiles(): Array<{ path: string; content: string }> {
  const rootDir = resolveTemplateDir();
  const entries: Array<{ path: string; content: string }> = [];

  function walk(currentDir: string, prefix: string): void {
    const items = readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const item of items) {
      if (item.name === "node_modules" || item.name === ".git") continue;
      const rel = prefix ? `${prefix}/${item.name}` : item.name;
      const abs = join(currentDir, item.name);
      if (item.isDirectory()) {
        walk(abs, rel);
      } else if (item.isFile()) {
        entries.push({
          path: normalizePath(rel),
          content: readFileSync(abs, "utf8"),
        });
      }
    }
  }

  walk(rootDir, "");
  return entries;
}

export function assertFileSize(content: string): number {
  const sizeBytes = Buffer.byteLength(content, "utf8");
  if (sizeBytes > MAX_FILE_BYTES) {
    throw new AppError(
      413,
      "FILE_TOO_LARGE",
      `File content exceeds ${MAX_FILE_BYTES} bytes limit`,
    );
  }
  return sizeBytes;
}

function objectKey(projectId: number, path: string): string {
  return `${projectId}/${path}`;
}

/**
 * Saves a file to MinIO, upserts project_files, and touches projects.updated_at (FILE-2).
 */
export async function saveFile(
  deps: StorageDeps,
  params: {
    projectId: number;
    path: string;
    content: string;
    userId: number;
    now: Date;
  },
): Promise<{ path: string; sizeBytes: number; updatedAt: string }> {
  const path = normalizePath(params.path);
  const sizeBytes = assertFileSize(params.content);

  await deps.s3.send(
    new PutObjectCommand({
      Bucket: deps.bucket,
      Key: objectKey(params.projectId, path),
      Body: Buffer.from(params.content, "utf8"),
      ContentType: "text/plain; charset=utf-8",
    }),
  );

  await deps.db.transaction(async (tx) => {
    await tx
      .insert(projectFiles)
      .values({
        projectId: params.projectId,
        path,
        sizeBytes,
        updatedBy: params.userId,
        updatedAt: params.now,
      })
      .onConflictDoUpdate({
        target: [projectFiles.projectId, projectFiles.path],
        set: {
          sizeBytes,
          updatedBy: params.userId,
          updatedAt: params.now,
        },
      });

    await tx
      .update(projects)
      .set({ updatedAt: params.now })
      .where(eq(projects.id, params.projectId));
  });

  return {
    path,
    sizeBytes,
    updatedAt: params.now.toISOString(),
  };
}

/**
 * Reads a file's content after verifying its index row in project_files (§7.4).
 */
export async function readFile(
  deps: StorageDeps,
  projectId: number,
  rawPath: string,
): Promise<{ path: string; content: string }> {
  const path = normalizePath(rawPath);

  const [row] = await deps.db
    .select({ path: projectFiles.path })
    .from(projectFiles)
    .where(and(eq(projectFiles.projectId, projectId), eq(projectFiles.path, path)))
    .limit(1);

  if (!row) {
    throw new AppError(404, "FILE_NOT_FOUND", `File ${path} not found`);
  }

  try {
    const result = await deps.s3.send(
      new GetObjectCommand({
        Bucket: deps.bucket,
        Key: objectKey(projectId, path),
      }),
    );
    if (!result.Body) {
      throw new AppError(404, "FILE_NOT_FOUND", `File ${path} not found`);
    }
    const content = await result.Body.transformToString("utf8");
    return { path, content };
  } catch (err) {
    if (err instanceof AppError) throw err;
    const code = (err as { name?: string; Code?: string }).name ?? (err as { Code?: string }).Code;
    if (code === "NoSuchKey") {
      throw new AppError(404, "FILE_NOT_FOUND", `File ${path} not found`);
    }
    throw err;
  }
}

/**
 * Deletes a file from MinIO and project_files, then touches projects.updated_at (FILE-2).
 */
export async function deleteFile(
  deps: StorageDeps,
  projectId: number,
  rawPath: string,
  now: Date,
): Promise<void> {
  const path = normalizePath(rawPath);

  const [existing] = await deps.db
    .select({ path: projectFiles.path })
    .from(projectFiles)
    .where(and(eq(projectFiles.projectId, projectId), eq(projectFiles.path, path)))
    .limit(1);

  if (!existing) {
    throw new AppError(404, "FILE_NOT_FOUND", `File ${path} not found`);
  }

  await deps.s3.send(
    new DeleteObjectCommand({
      Bucket: deps.bucket,
      Key: objectKey(projectId, path),
    }),
  );

  await deps.db.transaction(async (tx) => {
    await tx
      .delete(projectFiles)
      .where(and(eq(projectFiles.projectId, projectId), eq(projectFiles.path, path)));

    await tx.update(projects).set({ updatedAt: now }).where(eq(projects.id, projectId));
  });
}
