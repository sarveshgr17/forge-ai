import { collectionsSchema, DomainError, filePathSchema } from "@forge/shared";
import { tool } from "ai";
import { z } from "zod";
import { BACKEND_GUIDE, backendFiles } from "./backend.ts";
import type { Changeset } from "./changeset.ts";

const MAX_READ_PATHS = 20;
/** For one call, all files together. More would fill the prompts of all later steps. */
const MAX_READ_BYTES = 256 * 1024;

const MAX_EDITS = 50;

const textSchema = z.string().refine((text) => text.isWellFormed(), "Content must be valid Unicode");

export interface WrittenFile {
  path: string;
  content: string;
}

interface TextEdit {
  oldText: string;
  newText: string;
}

/** Applies the edits in order. Refuses all of them if one does not name exactly one place. */
export function applyEdits(content: string, edits: readonly TextEdit[]): string {
  let text = content;
  edits.forEach(({ oldText, newText }, index) => {
    const at = text.indexOf(oldText);
    const problem =
      at === -1 ? "was not found" : text.includes(oldText, at + 1) ? "is there more than once" : undefined;
    if (problem !== undefined) {
      throw new DomainError(
        "VALIDATION_FAILED",
        `Nothing was changed: oldText of edit ${String(index + 1)} ${problem}. Copy it exactly from the file, with enough lines around it to name one place.`,
      );
    }
    text = text.slice(0, at) + newText + text.slice(at + oldText.length);
  });
  return text;
}

/**
 * The model's only way to touch files. They see the turn's own changes, and change nothing but
 * the changeset. `written` gets the files that a call has changed, by the call's ID, where its
 * input does not say. A bad argument or a thrown DomainError goes back to the model as the result.
 */
export function createTools(changeset: Changeset, written = new Map<string, WrittenFile[]>()) {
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
        content: textSchema,
      }),
      execute({ path, content }) {
        changeset.write(path, content);
        return { ok: true };
      },
    }),

    edit_file: tool({
      description:
        "Change parts of a file that exists. Each oldText must be in the file exactly once, with the same spaces and line breaks. The edits apply in order, all of them or none.",
      inputSchema: z.object({
        path: filePathSchema,
        edits: z.array(z.object({ oldText: textSchema.min(1), newText: textSchema })).min(1).max(MAX_EDITS),
      }),
      async execute({ path, edits }, { toolCallId }) {
        const content = applyEdits(await changeset.read(path), edits);
        changeset.write(path, content);
        written.set(toolCallId, [{ path, content }]);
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

    enable_backend: tool({
      description:
        "Give the app a database and user accounts, or change its collections. Use it when data must be kept on a server, shared between people or devices, or when people sign in. Pass every collection the app needs, because this replaces the list. access: private = each signed-in user sees and changes only their own; shared = signed-in users see all and change their own; team = signed-in users see and change all; public = everybody reads, signed-in users add and change their own; inbox = everybody can add without signing in, only the app's owner reads, for example a contact form. Returns how to use it.",
      inputSchema: z.object({ collections: collectionsSchema }),
      execute({ collections }, { toolCallId }) {
        const files = backendFiles(collections);
        for (const { path, content } of files) changeset.write(path, content);
        written.set(toolCallId, files);
        return { ok: true, guide: BACKEND_GUIDE };
      },
    }),
  };
}

export type ChatTools = ReturnType<typeof createTools>;
