import { previewTicketResponseSchema, type SnapshotDetail } from "@forge/shared";
import { useQuery } from "@tanstack/react-query";
import { Check, LoaderCircle, RotateCw } from "lucide-react";
import { useState } from "react";
import { useApi } from "../../app/services.ts";
import { Button } from "../../components/ui/Button.tsx";
import { Loading, Notice } from "../../components/ui/Notice.tsx";
import { hasCode, messageOf } from "../../lib/http.ts";
import { keys } from "../../lib/query-keys.ts";
import { type DeployStep, useDeploy } from "./useDeploy.ts";

/** The proxy's cookie lasts an hour, and use does not extend it (D53). */
const RENEW_AFTER_MS = 50 * 60_000;

const STEPS: { step: DeployStep; label: string }[] = [
  { step: "queued", label: "Waiting for a free runner" },
  { step: "provisioning", label: "Creating the sandbox" },
  { step: "syncing", label: "Copying the files" },
  { step: "installing", label: "Installing packages and starting the app" },
];

function Progress({ step }: { step: DeployStep }) {
  const current = STEPS.findIndex((one) => one.step === step);
  return (
    <ol className="m-auto flex flex-col gap-3 p-6" aria-label="Deploy progress" aria-live="polite">
      {STEPS.map(({ step: one, label }, index) => (
        <li
          key={one}
          aria-current={index === current ? "step" : undefined}
          className={`flex items-center gap-3 ${index > current ? "text-ink-500" : "text-ink-900"} ${index === current ? "font-medium" : ""}`}
        >
          <span className="flex size-4 items-center justify-center">
            {index < current && <Check className="size-4 text-brand-600" />}
            {index === current && <LoaderCircle className="size-4 text-brand-600 motion-safe:animate-spin" />}
            {index > current && <span className="size-1.5 rounded-full bg-line" />}
          </span>
          {label}
        </li>
      ))}
    </ol>
  );
}

/** The running preview, if there is one. Every time this appears it asks for a ticket of its own. */
function Frame({
  projectId,
  isBehind,
  onDeploy,
}: {
  projectId: string;
  isBehind: boolean;
  /** Undefined for viewers. */
  onDeploy: (() => void) | undefined;
}) {
  const api = useApi();
  const [use] = useState(() => crypto.randomUUID());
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
      <div className="m-auto flex flex-col items-center gap-3 p-6 text-center">
        <p className="text-ink-700">This project has no running preview.</p>
        {onDeploy ? (
          <Button look="primary" onClick={onDeploy}>Run preview</Button>
        ) : (
          <>
            <p className="text-ink-500">An editor or owner can start one.</p>
            <Button disabled={ticket.isFetching} onClick={reload}>Check again</Button>
          </>
        )}
      </div>
    );
  }
  return (
    <>
      <div className="flex h-12 shrink-0 items-center justify-end gap-2 border-b border-line px-3">
        {isBehind && (
          <span className="mr-auto text-warn-700">This preview does not include the latest version.</span>
        )}
        <Button look="quiet" className="px-2" aria-label="Reload preview" disabled={ticket.isFetching} onClick={reload}>
          <RotateCw className="size-4" />
        </Button>
        {onDeploy && <Button look={isBehind ? "primary" : "secondary"} onClick={onDeploy}>Deploy again</Button>}
      </div>
      {ticket.error && (
        <div className="p-2">
          <Notice actions={<Button onClick={reload}>Try again</Button>}>{messageOf(ticket.error)}</Notice>
        </div>
      )}
      {ticket.data ? (
        // The key makes it a new frame. Changing `src` would add a step to the browser's history.
        <iframe
          key={ticket.data.url}
          src={ticket.data.url}
          title="Preview"
          sandbox="allow-scripts allow-forms allow-same-origin"
          referrerPolicy="no-referrer"
          className="min-h-0 w-full flex-1 bg-white"
        />
      ) : (
        !ticket.error && <Loading label="Opening the preview" />
      )}
    </>
  );
}

export function PreviewPanel({
  projectId,
  head,
  canEdit,
}: {
  projectId: string;
  head: SnapshotDetail;
  canEdit: boolean;
}) {
  const { state, start, reconnect } = useDeploy(projectId);
  const [firstHeadId, setFirstHeadId] = useState(head.id);
  // Manual edits are pushed to the sandbox, along with everything before them. Others are not (D45).
  const isBehind = head.id !== firstHeadId && (head.source === "AI" || head.source === "RESTORE");
  const deploy = () => {
    setFirstHeadId(head.id);
    void start();
  };
  return (
    <section aria-label="Live preview" className="flex h-full flex-col">
      {state.status === "running" && <Progress step={state.step} />}
      {state.status === "disconnected" && (
        <div className="p-2">
          <Notice tone="warn" actions={<Button onClick={() => { void reconnect(); }}>Reconnect</Button>}>
            The connection was lost. The deploy goes on without it.
          </Notice>
        </div>
      )}
      {state.status === "idle" && (
        <>
          {state.error !== undefined && <div className="p-2"><Notice>{state.error}</Notice></div>}
          <Frame projectId={projectId} isBehind={isBehind} onDeploy={canEdit ? deploy : undefined} />
        </>
      )}
    </section>
  );
}
