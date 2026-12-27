import type { ProjectRole } from "@forge/shared";

export const ROLE_NAMES: Record<ProjectRole, string> = { OWNER: "Owner", EDITOR: "Editor", VIEWER: "Viewer" };

export function RoleBadge({ role }: { role: ProjectRole }) {
  return (
    <span className="shrink-0 rounded-full bg-fg/[0.07] px-2 py-0.5 text-[11px] font-medium text-fg-3">
      {ROLE_NAMES[role]}
    </span>
  );
}
