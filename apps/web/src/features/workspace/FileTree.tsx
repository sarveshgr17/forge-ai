import { ChevronRight } from "lucide-react";
import { type ReactNode, useState } from "react";
import { cn } from "../../lib/cn.ts";
import { FileIcon, FolderIcon } from "./FileIcon.tsx";

interface Folder {
  path: string;
  folders: Map<string, Folder>;
  files: string[];
}

function toTree(paths: string[]): Folder {
  const root: Folder = { path: "", folders: new Map(), files: [] };
  for (const path of [...paths].sort()) {
    let folder = root;
    for (const name of path.split("/").slice(0, -1)) {
      let next = folder.folders.get(name);
      if (!next) {
        next = { path: `${folder.path}${name}/`, folders: new Map(), files: [] };
        folder.folders.set(name, next);
      }
      folder = next;
    }
    folder.files.push(path);
  }
  return root;
}

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const ROW =
  "flex h-7 w-full items-center gap-1.5 rounded-md pr-2 text-left text-[13px] text-fg-2 outline-none transition-colors hover:bg-fg/[0.06] focus-visible:ring-2 focus-visible:ring-accent/50";

export function FileTree({
  paths,
  selected,
  marks,
  onSelect,
}: {
  paths: string[];
  selected: string | undefined;
  /** Paths with changes that are not saved yet, and what kind. */
  marks: ReadonlyMap<string, string>;
  onSelect: (path: string) => void;
}) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const toggle = (path: string) => {
    setClosed((before) => {
      const after = new Set(before);
      if (!after.delete(path)) after.add(path);
      return after;
    });
  };

  const rows = ({ folders, files }: Folder, depth: number): ReactNode => (
    <ul>
      {[...folders].map(([name, folder]) => {
        const isOpen = !closed.has(folder.path);
        return (
          <li key={folder.path}>
            <button
              type="button"
              aria-expanded={isOpen}
              className={ROW}
              style={{ paddingLeft: depth * 14 + 6 }}
              onClick={() => { toggle(folder.path); }}
            >
              <ChevronRight className={cn("size-3.5 shrink-0 text-fg-4 transition-transform", isOpen && "rotate-90")} />
              <FolderIcon isOpen={isOpen} />
              <span className="truncate">{name}</span>
            </button>
            {isOpen && rows(folder, depth + 1)}
          </li>
        );
      })}
      {files.map((path) => {
        const mark = marks.get(path);
        return (
          <li key={path}>
            <button
              type="button"
              aria-label={path}
              aria-current={path === selected}
              title={path}
              className={cn(ROW, path === selected && "bg-fg/[0.09] font-medium text-fg-heading hover:bg-fg/[0.09]")}
              style={{ paddingLeft: depth * 14 + 25 }}
              onClick={() => { onSelect(path); }}
            >
              <FileIcon path={path} />
              <span className="min-w-0 flex-1 truncate">{nameOf(path)}</span>
              {mark !== undefined && <span className="text-[11px] text-warning-fg">{mark}</span>}
            </button>
          </li>
        );
      })}
    </ul>
  );
  return <nav aria-label="Files">{rows(toTree(paths), 0)}</nav>;
}
