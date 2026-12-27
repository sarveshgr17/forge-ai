import { File, FileCodeCorner, FileText, Folder, FolderOpen, Image, type LucideIcon, Palette } from "lucide-react";
import { cn } from "../../lib/cn.ts";

const OTHER: [LucideIcon, string] = [File, "text-fg-3"];
const LOOKS: [extensions: string, look: [LucideIcon, string]][] = [
  ["ts tsx", [FileCodeCorner, "text-sky-500"]],
  ["js jsx mjs cjs", [FileCodeCorner, "text-amber-500"]],
  ["json", [FileCodeCorner, "text-amber-600"]],
  ["css scss less", [Palette, "text-pink-500"]],
  ["html htm", [FileCodeCorner, "text-orange-500"]],
  ["md mdx txt", [FileText, "text-fg-3"]],
  ["svg png jpg jpeg gif webp ico", [Image, "text-emerald-500"]],
];
const BY_EXTENSION = new Map(LOOKS.flatMap(([extensions, look]) => extensions.split(" ").map((one) => [one, look] as const)));

export function FileIcon({ path }: { path: string }) {
  const [Icon, color] = BY_EXTENSION.get(path.slice(path.lastIndexOf(".") + 1).toLowerCase()) ?? OTHER;
  return <Icon className={cn("size-[15px] shrink-0", color)} />;
}

export function FolderIcon({ isOpen }: { isOpen: boolean }) {
  const Icon = isOpen ? FolderOpen : Folder;
  return <Icon className="size-[15px] shrink-0 text-fg-3" />;
}
