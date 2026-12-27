import type { Project } from "@forge/shared";
import { ArrowRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { usePrefs } from "../../app/prefs.tsx";
import { useUser } from "../../app/services.ts";
import { BRAND } from "../../brand/brand.ts";
import { HeroArt } from "../../brand/HeroArt.tsx";
import { Button } from "../../components/ui/Button.tsx";
import { SearchField } from "../../components/ui/Field.tsx";
import { Notice } from "../../components/ui/Notice.tsx";
import { cn } from "../../lib/cn.ts";
import { messageOf } from "../../lib/http.ts";
import { TemplateCard } from "../templates/TemplateCard.tsx";
import { findTemplates } from "../templates/templates.ts";
import { NoProjects, ProjectGrid, ProjectSkeletons } from "./ProjectCard.tsx";
import { nameFromPrompt, type PromptState } from "./prompt.ts";
import { PromptBox } from "./PromptBox.tsx";
import { useThink } from "./ThinkToggle.tsx";
import { byDate, byLastViewed, useProjects, useSaveProject } from "./queries.ts";

const TABS = { recent: "Recently viewed", mine: "My projects", shared: "Shared with me", templates: "Templates" };
type Tab = keyof typeof TABS;
const SHOWN = 9;

const MORE = "mt-6 inline-flex items-center gap-1.5 font-medium text-fg-heading hover:underline";

function Projects({ tab, search }: { tab: Exclude<Tab, "templates">; search: string }) {
  const { prefs } = usePrefs();
  const projects = useProjects();
  if (!projects.data) {
    if (!projects.error) return <ProjectSkeletons />;
    const retry = <Button size="sm" onClick={() => { void projects.refetch(); }}>Try again</Button>;
    return <Notice actions={retry}>{messageOf(projects.error)}</Notice>;
  }
  const isIn: Record<typeof tab, (project: Project) => boolean> = {
    recent: () => true,
    mine: ({ role }) => role === "OWNER",
    shared: ({ role }) => role !== "OWNER",
  };
  const found = projects.data.filter((one) => isIn[tab](one) && one.name.toLowerCase().includes(search));
  const sorted = tab === "recent" ? byLastViewed(found, prefs.viewed) : found.toSorted(byDate("updatedAt"));
  if (sorted.length === 0) {
    if (search !== "") return <NoProjects title="No projects match your search">Try a different name.</NoProjects>;
    return tab === "shared" ? (
      <NoProjects title="Nothing is shared with you yet">Projects that others add you to show up here.</NoProjects>
    ) : (
      <NoProjects title="No projects yet">Describe an app in the box above to create your first one.</NoProjects>
    );
  }
  return (
    <>
      <ProjectGrid projects={sorted.slice(0, SHOWN)} />
      {sorted.length > SHOWN && <Link to="/projects" className={MORE}>View all projects <ArrowRight className="size-3.5" /></Link>}
    </>
  );
}

export function DashboardPage() {
  const user = useUser();
  const navigate = useNavigate();
  const { state } = useLocation() as { state: PromptState | null };
  const handedOver = state?.prompt;
  const [prompt, setPrompt] = useState(handedOver ?? "");
  const [wantsThink, setWantsThink] = useState(false);
  const think = useThink(wantsThink, setWantsThink);
  const [tab, setTab] = useState<Tab>("recent");
  const [search, setSearch] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const { mutate: create, isPending, error } = useSaveProject();

  /** Creates a project. The workspace then sends the prompt as its first message. */
  const start = useCallback((text: string, isThink = false) => {
    create({ name: nameFromPrompt(text) }, {
      onSuccess: ({ id }) => {
        const state: PromptState = { prompt: text, ...(isThink && { think: true }) };
        void navigate(`/projects/${id}`, { state });
      },
    });
  }, [create, navigate]);

  // From the landing page or a template. Taken out of the history, or a reload would do it again.
  useEffect(() => {
    if (handedOver === undefined) return;
    let isCurrent = true;
    // Later, because in development React runs every effect twice at first.
    queueMicrotask(() => {
      if (!isCurrent) return;
      void navigate("/dashboard", { replace: true, state: null });
      start(handedOver);
    });
    return () => { isCurrent = false; };
  }, [handedOver, navigate, start]);
  useEffect(() => { input.current?.focus({ preventScroll: true }); }, []);

  const query = search.trim().toLowerCase();
  return (
    <div className="pb-16">
      <section className="relative isolate m-2 overflow-hidden rounded-[22px] sm:m-3">
        <HeroArt />
        <div className="relative px-5 pt-16 pb-20 text-center sm:pt-24 sm:pb-28">
          <h1 className="display animate-slide-up text-[32px] sm:text-[44px]">Ready to build, {user.name.split(/\s/)[0]}?</h1>
          <p className="mt-3 animate-slide-up text-base text-fg-2 [animation-delay:60ms]">
            Describe an app and {BRAND} will start building it.
          </p>
          <div className="mx-auto mt-8 max-w-[660px] animate-slide-up [animation-delay:120ms]">
            <PromptBox
              value={prompt}
              onChange={setPrompt}
              onSubmit={() => { start(prompt, think.isOn); }}
              isBusy={isPending}
              inputRef={input}
              think={think}
            />
            {error && <Notice className="mt-3 bg-surface text-left">{messageOf(error)}</Notice>}
          </div>
        </div>
      </section>

      <section aria-label="Projects and templates" className="mx-auto mt-6 w-full max-w-[1200px] px-5 sm:px-8">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div role="group" aria-label="Show" className="flex flex-wrap gap-1">
            {(Object.keys(TABS) as Tab[]).map((one) => (
              <button
                key={one}
                type="button"
                aria-pressed={tab === one}
                onClick={() => { setTab(one); }}
                className={cn("h-8 rounded-full px-3.5 transition-colors", tab === one ? "bg-fg/[0.08] font-medium text-fg-heading" : "text-fg-3 hover:bg-fg/[0.05] hover:text-fg")}
              >
                {TABS[one]}
              </button>
            ))}
          </div>
          <SearchField label={tab === "templates" ? "Search templates" : "Search projects"} value={search} onChange={setSearch} className="w-full sm:w-64" />
        </div>
        {tab === "templates" ? (
          <>
            <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
              {findTemplates(query).slice(0, 8).map((template) => (
                <TemplateCard key={template.id} template={template} isDisabled={isPending} onClick={() => { start(template.prompt); }} />
              ))}
            </ul>
            <Link to="/templates" className={MORE}>Browse all templates <ArrowRight className="size-3.5" /></Link>
          </>
        ) : (
          <Projects tab={tab} search={query} />
        )}
      </section>
    </div>
  );
}
