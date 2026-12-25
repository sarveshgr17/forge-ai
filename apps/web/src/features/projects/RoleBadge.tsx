import type { ProjectRole } from "@forge/shared";

export const ROLE_NAMES: Record<ProjectRole, string> = { OWNER: "Owner", EDITOR: "Editor", VIEWER: "Viewer" };

export function RoleBadge({ role }: { role: ProjectRole }) {
  return (
    <span className="rounded-full border border-line bg-white px-2 py-0.5 text-xs text-ink-700">
      {ROLE_NAMES[role]}
    </span>
  );
}
