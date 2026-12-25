import type { Project, SnapshotDetail } from "@forge/shared";
import { History, Users } from "lucide-react";
import { Tabs } from "radix-ui";
import { useEffect, useState } from "react";
import { Link, useBlocker, useNavigate, useParams } from "react-router";
import { AccountMenu } from "../../app/AppShell.tsx";
import { LogoMark } from "../../brand/Logo.tsx";
import { Button } from "../../components/ui/Button.tsx";
import { Confirm } from "../../components/ui/Dialog.tsx";
import { LoadError, Loading } from "../../components/ui/Notice.tsx";
import { messageOf } from "../../lib/http.ts";
import { MembersDialog } from "../members/MembersDialog.tsx";
import { ProjectMenu } from "../projects/ProjectMenu.tsx";
import { RoleBadge } from "../projects/RoleBadge.tsx";
import { ChatPanel } from "./ChatPanel.tsx";
import { CodePanel } from "./CodePanel.tsx";
import { PreviewPanel } from "./PreviewPanel.tsx";
import { useHead, useProject } from "./queries.ts";
import { SnapshotHistory } from "./SnapshotHistory.tsx";
import { useDrafts } from "./useDrafts.ts";
import { useGeneration } from "./useGeneration.ts";

/** Keeps the user from losing edits, or a running turn, by leaving. */
function LeaveGuard({ hasDrafts, isRunning }: { hasDrafts: boolean; isRunning: boolean }) {
  const isBusy = hasDrafts || isRunning;
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) => isBusy && currentLocation.pathname !== nextLocation.pathname,
  );
  useEffect(() => {
    if (!isBusy) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => { window.removeEventListener("beforeunload", warn); };
  }, [isBusy]);
  if (blocker.state !== "blocked") return null;
  return (
    <Confirm
      title="Leave this project?"
      action="Discard and leave"
      cancel="Stay"
      onConfirm={() => { blocker.proceed(); }}
      onClose={() => { blocker.reset(); }}
    >
      {isRunning
        ? "The AI is still working. Leaving stops it and discards its file changes, and any edits you have not saved."
        : "You have edits that are not saved."}
    </Confirm>
  );
}

const TAB =
  "h-8 rounded-md px-3 max-sm:px-2 font-medium text-ink-700 hover:text-ink-900 data-[state=active]:bg-brand-100 data-[state=active]:text-brand-700";
const PANEL = "min-h-0 flex-1 data-[state=inactive]:hidden";

function Panels({ project, head }: { project: Project; head: SnapshotDetail }) {
  const navigate = useNavigate();
  const generation = useGeneration(project.id);
  const drafts = useDrafts();
  const [tab, setTab] = useState("code");
  // From the first look on. An open preview keeps its sandbox alive, so not before.
  const [hasPreview, setHasPreview] = useState(false);
  const [open, setOpen] = useState<"history" | "members">();
  const close = () => { setOpen(undefined); };
  const goHome = () => { void navigate("/"); };
  const canEdit = project.role !== "VIEWER";

  return (
    <Tabs.Root
      value={tab}
      onValueChange={(next) => {
        setTab(next);
        if (next === "preview") setHasPreview(true);
      }}
      className="flex h-full flex-col bg-white"
    >
      <header className="flex h-13 shrink-0 items-center gap-2 border-b border-line px-3 max-sm:gap-0 max-sm:px-1">
        <Link to="/" aria-label="All projects" className="rounded-md p-1.5 hover:bg-brand-50"><LogoMark className="size-6" /></Link>
        <h1 className="min-w-0 truncate font-semibold">{project.name}</h1>
        <span className="max-sm:hidden"><RoleBadge role={project.role} /></span>
        <ProjectMenu project={project} onGone={goHome} />
        <Tabs.List aria-label="View" className="mx-auto flex gap-1">
          <Tabs.Trigger value="code" className={TAB}>Code</Tabs.Trigger>
          <Tabs.Trigger value="preview" className={TAB}>Preview</Tabs.Trigger>
        </Tabs.List>
        <Button look="quiet" aria-label="History" className="max-md:px-2" onClick={() => { setOpen("history"); }}>
          <History className="size-4" /><span className="max-md:hidden">History</span>
        </Button>
        <Button look="quiet" aria-label="Members" className="max-md:px-2" onClick={() => { setOpen("members"); }}>
          <Users className="size-4" /><span className="max-md:hidden">Members</span>
        </Button>
        <AccountMenu />
      </header>
      <div className="flex min-h-0 flex-1 flex-col-reverse lg:flex-row">
        <ChatPanel projectId={project.id} generation={generation} canEdit={canEdit} />
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          <Tabs.Content value="code" forceMount className={PANEL}>
            <CodePanel
              projectId={project.id}
              head={head}
              drafts={drafts}
              staged={generation.staged}
              canEdit={canEdit}
              isGenerating={generation.isRunning}
            />
          </Tabs.Content>
          <Tabs.Content value="preview" forceMount className={PANEL}>
            {hasPreview && <PreviewPanel projectId={project.id} head={head} canEdit={canEdit} />}
          </Tabs.Content>
        </main>
      </div>
      {open === "history" && (
        <SnapshotHistory
          projectId={project.id}
          headId={head.id}
          canRestore={canEdit && !generation.isRunning}
          onClose={close}
        />
      )}
      {open === "members" && <MembersDialog project={project} onClose={close} onLeft={goHome} />}
      <LeaveGuard hasDrafts={Object.keys(drafts.byPath).length > 0} isRunning={generation.isRunning} />
    </Tabs.Root>
  );
}

function Workspace({ projectId }: { projectId: string }) {
  const project = useProject(projectId);
  const head = useHead(projectId);
  if (project.data && head.data) return <Panels project={project.data} head={head.data} />;
  const error = project.error ?? head.error;
  if (!error) return <Loading label="Opening the project" />;
  const retry = () => { void Promise.all([project.refetch(), head.refetch()]); };
  return (
    <div className="flex h-full flex-col">
      <Link to="/" className="p-4 font-medium text-brand-600 hover:underline">All projects</Link>
      <LoadError message={messageOf(error)} onRetry={retry} />
    </div>
  );
}

export function WorkspacePage() {
  const { projectId = "" } = useParams();
  // The key starts every panel afresh, so that nothing of one project shows up in another.
  return <Workspace key={projectId} projectId={projectId} />;
}
