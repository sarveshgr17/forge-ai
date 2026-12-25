import { filePathSchema } from "@forge/shared";
import { tool } from "ai";
import { z } from "zod";
import type { Changeset } from "./changeset.ts";

const MAX_READ_PATHS = 20;
/** For one call, all files together. More would fill the prompts of all later steps. */
const MAX_READ_BYTES = 256 * 1024;

/**
 * The model's only way to touch files. They see the turn's own changes, and change nothing but
 * the changeset. A bad argument or a thrown DomainError goes back to the model as the result.
 */
export function createTools(changeset: Changeset) {
  return {
    list_files: tool({
      description: "List every file in the project with its size.",
      inputSchema: z.object({}),
      execute: () => ({ files: changeset.list() }),
    }),

    read_files: tool({
      description: `Read up to ${String(MAX_READ_PATHS)} files.`,
      inputSchema: z.object({ paths: z.array(filePathSchema).min(1).max(MAX_READ_PATHS) }),
      async execute({ paths }) {
        let room = MAX_READ_BYTES;
        const files: ({ path: string; content: string } | { path: string; error: string })[] = [];
        for (const path of new Set(paths)) {
          const sizeBytes = changeset.sizeOf(path);
          if (sizeBytes === undefined) {
            files.push({ path, error: "File not found" });
          } else if (sizeBytes > room) {
            files.push({ path, error: "Left out: too large to read together with the others" });
          } else {
            room -= sizeBytes;
            files.push({ path, content: await changeset.read(path) });
          }
        }
        return { files };
      },
    }),

    write_file: tool({
      description: "Create a file, or replace all of its content.",
      inputSchema: z.object({
        path: filePathSchema,
        content: z.string().refine((text) => text.isWellFormed(), "Content must be valid Unicode"),
      }),
      execute({ path, content }) {
        changeset.write(path, content);
        return { ok: true };
      },
    }),

    delete_file: tool({
      description: "Delete a file.",
      inputSchema: z.object({ path: filePathSchema }),
      execute({ path }) {
        changeset.delete(path);
        return { ok: true };
      },
    }),
  };
}

export type ChatTools = ReturnType<typeof createTools>;
