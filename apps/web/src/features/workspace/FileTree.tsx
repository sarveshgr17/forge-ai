import { ChevronDown, ChevronRight } from "lucide-react";
import { type ReactNode, useState } from "react";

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
const ROW = "flex h-7 w-full items-center gap-1 rounded-md pr-2 text-left hover:bg-brand-50";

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
        const Chevron = isOpen ? ChevronDown : ChevronRight;
        return (
          <li key={folder.path}>
            <button
              type="button"
              aria-expanded={isOpen}
              className={`${ROW} text-ink-700`}
              style={{ paddingLeft: depth * 12 + 4 }}
              onClick={() => { toggle(folder.path); }}
            >
              <Chevron className="size-3.5 shrink-0" /><span className="truncate">{name}</span>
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
              className={`${ROW} ${path === selected ? "bg-brand-100 font-medium text-brand-700" : ""}`}
              style={{ paddingLeft: depth * 12 + 22 }}
              onClick={() => { onSelect(path); }}
            >
              <span className="min-w-0 flex-1 truncate">{nameOf(path)}</span>
              {mark !== undefined && <span className="text-xs text-brand-600">{mark}</span>}
            </button>
          </li>
        );
      })}
    </ul>
  );
  return <nav aria-label="Files">{rows(toTree(paths), 0)}</nav>;
}
