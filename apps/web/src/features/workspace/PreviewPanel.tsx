import { previewTicketResponseSchema } from "@forge/shared";
import { useQuery } from "@tanstack/react-query";
import { Check, Globe, Laptop, LoaderCircle, type LucideIcon, Play, RotateCw, Smartphone, Sparkles, Square, Tablet } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useApi } from "../../app/services.ts";
import { Button } from "../../components/ui/Button.tsx";
import { Loading, Notice } from "../../components/ui/Notice.tsx";
import { Tip } from "../../components/ui/Tip.tsx";
import { cn } from "../../lib/cn.ts";
import { hasCode, messageOf } from "../../lib/http.ts";
import { keys } from "../../lib/query-keys.ts";
import type { Deploy, DeployFailure, DeployStep } from "./useDeploy.ts";

/** The proxy's cookie lasts an hour, and use does not extend it (D53). */
const RENEW_AFTER_MS = 50 * 60_000;

const STEPS: { step: DeployStep; label: string }[] = [
  { step: "queued", label: "Waiting for a free runner" },
  { step: "provisioning", label: "Creating the sandbox" },
  { step: "syncing", label: "Copying the files" },
  { step: "installing", label: "Installing packages and starting the app" },
];

const DEVICES = {
  desktop: { label: "Desktop", Icon: Laptop, width: "100%" },
  tablet: { label: "Tablet", Icon: Tablet, width: "768px" },
  mobile: { label: "Mobile", Icon: Smartphone, width: "390px" },
} satisfies Record<string, { label: string; Icon: LucideIcon; width: string }>;
type Device = keyof typeof DEVICES;

/** Refuses invalid, non-HTTP, or same-origin URLs before passing them to an iframe with allow-same-origin. */
function previewUrlOf(raw: string | undefined): URL | undefined {
  if (raw === undefined) return undefined;
  const parsed = URL.parse(raw);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return undefined;
  if (parsed.origin === window.location.origin) return undefined;
  return parsed;
}

/** In the middle of the panel, when there is no preview to show. */
function Empty({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="grid min-h-0 flex-1 place-items-center overflow-y-auto bg-depth p-6">
      <div className="flex max-w-sm flex-col items-center text-center">
        <span className="mb-4 grid size-12 place-items-center rounded-2xl bg-linear-to-br/srgb from-brand-blue via-brand-violet to-brand-rose text-white shadow-surface">
          {icon}
        </span>
        <p className="font-medium text-fg-heading">{title}</p>
        {children}
      </div>
    </div>
  );
}

function StopButton({ onStop, className }: { onStop: () => Promise<unknown>; className?: string }) {
  const [isStopping, setIsStopping] = useState(false);
  const stop = async () => {
    setIsStopping(true);
    await onStop();
    setIsStopping(false);
  };
  return (
    <Button size="sm" aria-label="Stop preview" className={className} disabled={isStopping} onClick={() => { void stop(); }}>
      <Square className="size-2.5 fill-current" />Stop
    </Button>
  );
}

/** Why the last deploy failed, with what the app printed, if that can help. */
function Failure({ failure: { message, output }, isBusy, onFix }: {
  failure: DeployFailure;
  isBusy: boolean;
  onFix: ((failure: DeployFailure) => void) | undefined;
}) {
  const canFix = output !== undefined && onFix !== undefined;
  return (
    <div className="m-2 flex flex-col gap-2">
      <Notice
        actions={canFix && (
          <Button size="sm" disabled={isBusy} onClick={() => { onFix({ message, output }); }}>
            <Sparkles className="size-3.5" />Fix with AI
          </Button>
        )}
      >
        {message}
      </Notice>
      {output !== undefined && (
        <pre
          aria-label="What the app printed"
          tabIndex={0}
          className="max-h-48 overflow-auto rounded-xl border border-line bg-surface p-3 font-mono text-xs wrap-anywhere whitespace-pre-wrap text-fg-2 outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
        >
          {output}
        </pre>
      )}
    </div>
  );
}

function Progress({ step, onStop }: { step: DeployStep; onStop: (() => Promise<unknown>) | undefined }) {
  const current = STEPS.findIndex((one) => one.step === step);
  return (
    <Empty icon={<LoaderCircle className="size-5 animate-spin" />} title="Starting your preview">
      <ol className="mt-4 flex flex-col gap-3 text-left" aria-label="Deploy progress" aria-live="polite">
        {STEPS.map(({ step: one, label }, index) => (
          <li
            key={one}
            aria-current={index === current ? "step" : undefined}
            className={cn("flex items-center gap-3 text-fg-2", index > current && "text-fg-4", index === current && "font-medium text-fg-heading")}
          >
            <span className="grid size-4 place-items-center">
              {index < current && <Check className="size-4 text-success" />}
              {index === current && <LoaderCircle className="size-4 animate-spin" />}
              {index > current && <span className="size-1.5 rounded-full bg-line-strong" />}
            </span>
            {label}
          </li>
        ))}
      </ol>
      {onStop && <StopButton onStop={onStop} className="mt-6" />}
    </Empty>
  );
}

function DevicePicker({ device, onChange }: { device: Device; onChange: (device: Device) => void }) {
  return (
    <div role="group" aria-label="Device size" className="flex rounded-lg bg-fg/[0.06] p-0.5 max-sm:hidden">
      {(Object.keys(DEVICES) as Device[]).map((one) => {
        const { label, Icon } = DEVICES[one];
        return (
          <Tip key={one} label={label}>
            <button
              type="button"
              aria-label={label}
              aria-pressed={device === one}
              onClick={() => { onChange(one); }}
              className="grid h-7 w-8 place-items-center rounded-md text-fg-3 outline-none transition-colors hover:text-fg focus-visible:ring-2 focus-visible:ring-accent/50 aria-pressed:bg-surface aria-pressed:text-fg aria-pressed:shadow-surface"
            >
              <Icon className="size-[15px]" />
            </button>
          </Tip>
        );
      })}
    </div>
  );
}

/** The running preview, if there is one. Every time this appears it asks for a ticket of its own. */
function Frame({
  projectId,
  onDeploy,
  onStop,
}: {
  projectId: string;
  /** Undefined for viewers, as is `onStop`. */
  onDeploy: (() => void) | undefined;
  onStop: (() => Promise<boolean>) | undefined;
}) {
  const api = useApi();
  const [use] = useState(() => crypto.randomUUID());
  const [device, setDevice] = useState<Device>("desktop");
  const ticket = useQuery({
    queryKey: keys.previewTicket(projectId, use),
    queryFn: ({ signal }) =>
      api.json(`/api/projects/${projectId}/preview-ticket`, previewTicketResponseSchema, {
        method: "POST",
        signal,
      }),
    gcTime: 0,
    refetchOnReconnect: false,
    refetchInterval: ({ state }) => (state.error ? false : RENEW_AFTER_MS),
    refetchIntervalInBackground: true,
    // The interval stands still while the computer sleeps. This catches up.
    refetchOnWindowFocus: ({ state }) =>
      Date.now() - state.dataUpdatedAt > RENEW_AFTER_MS ? "always" : false,
  });
  const reload = () => { void ticket.refetch(); };

  if (hasCode(ticket.error, "NOT_FOUND")) {
    return (
      <Empty icon={<Play className="size-5 fill-current" />} title="This project has no running preview.">
        {onDeploy ? (
          <>
            <p className="mt-1 text-fg-3">Run it to see your app live, on the screen of a computer, tablet or phone.</p>
            <Button look="primary" className="mt-5" onClick={onDeploy}><Play className="size-3 fill-current" />Run preview</Button>
          </>
        ) : (
          <>
            <p className="mt-1 text-fg-3">An editor or owner can start one.</p>
            <Button className="mt-5" disabled={ticket.isFetching} onClick={reload}>Check again</Button>
          </>
        )}
      </Empty>
    );
  }
  const isDesktop = device === "desktop";
  const previewUrl = previewUrlOf(ticket.data?.url);
  const hasUnsafeUrl = ticket.data !== undefined && previewUrl === undefined;
  return (
    <>
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-3">
        <DevicePicker device={device} onChange={setDevice} />
        <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-line bg-surface px-2.5 text-xs text-fg-3">
          <Globe className="size-3.5 shrink-0 text-fg-4" />
          {/* Without the ticket, which nobody else should see. */}
          <span className="truncate">{previewUrl ? previewUrl.host : hasUnsafeUrl ? "Unavailable" : "Opening…"}</span>
        </div>
        <Tip label="Reload">
          <Button look="quiet" size="icon" aria-label="Reload preview" disabled={ticket.isFetching} onClick={reload}>
            <RotateCw className="size-4" />
          </Button>
        </Tip>
        {onStop && <StopButton onStop={async () => { if (await onStop()) await ticket.refetch(); }} />}
        {onDeploy && <Button size="sm" onClick={onDeploy}>Deploy again</Button>}
      </div>
      {ticket.error && (
        <Notice className="m-2" actions={<Button size="sm" onClick={reload}>Try again</Button>}>{messageOf(ticket.error)}</Notice>
      )}
      {hasUnsafeUrl && (
        <Notice className="m-2">The preview address is not safe to open.</Notice>
      )}
      {previewUrl ? (
        <div className="min-h-0 flex-1 overflow-auto bg-depth">
          <div
            className={cn("mx-auto h-full transition-[max-width] duration-300", !isDesktop && "py-4")}
            style={{ maxWidth: DEVICES[device].width }}
          >
            {/* The key makes it a new frame. Changing `src` would add a step to the browser's history. */}
            <iframe
              key={previewUrl.href}
              src={previewUrl.href}
              title="Preview"
              sandbox="allow-scripts allow-forms allow-same-origin"
              referrerPolicy="no-referrer"
              className={cn("size-full bg-white", !isDesktop && "rounded-2xl border border-line shadow-float")}
            />
          </div>
        </div>
      ) : (
        !ticket.error && !hasUnsafeUrl && <Loading label="Opening the preview" />
      )}
    </>
  );
}

export function PreviewPanel({
  projectId,
  deploy: { state, reconnect, stop },
  isGenerating,
  onDeploy,
  onFix,
}: {
  projectId: string;
  deploy: Deploy;
  isGenerating: boolean;
  /** Undefined for viewers, as is `onFix`. */
  onDeploy: (() => void) | undefined;
  onFix: ((failure: DeployFailure) => void) | undefined;
}) {
  const onStop = onDeploy && stop;
  return (
    <section aria-label="Live preview" className="flex h-full flex-col">
      {state.status === "running" && <Progress step={state.step} onStop={state.jobId === undefined ? undefined : onStop} />}
      {state.status === "disconnected" && (
        <Notice
          tone="warn"
          className="m-2"
          actions={<Button size="sm" onClick={() => { void reconnect(); }}>Reconnect</Button>}
        >
          The connection was lost. The deploy goes on without it.
        </Notice>
      )}
      {state.status === "idle" && (
        <>
          {state.failure && <Failure failure={state.failure} isBusy={isGenerating} onFix={onFix} />}
          <Frame projectId={projectId} onDeploy={onDeploy} onStop={onStop} />
        </>
      )}
    </section>
  );
}
