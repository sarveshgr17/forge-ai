import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";

const STARTER = join(import.meta.dirname, "../../../templates/starter");

export interface TemplateFile {
  path: string;
  content: Buffer;
}

/** Reads the app that every new project starts from. */
export async function loadStarterTemplate(): Promise<TemplateFile[]> {
  const entries = await readdir(STARTER, { recursive: true, withFileTypes: true });
  return Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map(async (entry) => {
        const file = join(entry.parentPath, entry.name);
        return {
          path: relative(STARTER, file).split(sep).join("/"),
          content: await readFile(file),
        };
      }),
  );
}
