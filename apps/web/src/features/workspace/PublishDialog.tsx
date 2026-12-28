import type { Project } from "@forge/shared";
import { Copy, ExternalLink, Globe, LoaderCircle } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useUser } from "../../app/services.ts";
import { Button, buttonLook } from "../../components/ui/Button.tsx";
import { Confirm, Dialog } from "../../components/ui/Dialog.tsx";
import { LoadError, Loading, Notice } from "../../components/ui/Notice.tsx";
import { messageOf } from "../../lib/http.ts";
import { VerifyNotice } from "../auth/VerifyNotice.tsx";
import { usePublish } from "./usePublish.ts";

const time = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success("Link copied");
  } catch {
    toast.error("The browser did not allow copying. Select the link instead.");
  }
}

/** Puts the app on an address that anybody can open. */
export function PublishDialog({ project, version, onFix, onClose }: {
  project: Project;
  /** The newest one, which would be published. */
  version: number;
  /** Undefined for viewers. */
  onFix: ((output: string) => void) | undefined;
  onClose: () => void;
}) {
  const { isEmailVerified } = useUser();
  const { state, error, refetch, isBusy, publish, unpublish } = usePublish(project.id);
  const [isAsking, setIsAsking] = useState(false);
  const isOwner = project.role === "OWNER";
  const live = state?.live;
  const latest = state?.latest;
  const isCurrent = live?.version === version;
  const problem = publish.error ?? unpublish.error;
  const failure = latest?.status === "FAILED" ? latest.error : null;
  return (
    <Dialog title="Publish" description="Anybody with the link can open a published app, without a Forge.ai account." onClose={onClose}>
      <div className="flex flex-col gap-4">
        {!state && (error ? <LoadError message={messageOf(error)} onRetry={() => { void refetch(); }} /> : <Loading />)}
        {isOwner && !isEmailVerified && <VerifyNotice />}
        {live && (
          <div className="rounded-xl border border-line p-3">
            <p className="flex items-center gap-2 text-xs font-medium text-success"><Globe className="size-3.5" />Live</p>
            <p className="mt-1 font-mono text-[13px] break-all text-fg-heading select-all">{live.url}</p>
            <p className="mt-1 text-xs text-fg-3">
              {`Version ${String(live.version)}, published ${time.format(new Date(live.publishedAt))}.`}
              {!isCurrent && ` The newest version is ${String(version)}.`}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <a href={live.url} target="_blank" rel="noreferrer" className={buttonLook({ size: "sm" })}><ExternalLink className="size-3.5" />Open</a>
              <Button size="sm" onClick={() => { void copy(live.url); }}><Copy className="size-3.5" />Copy link</Button>
            </div>
          </div>
        )}
        {state && !live && !isBusy && <p className="text-fg-2">{isOwner ? "This app is not public yet." : "This app is not public. An owner can publish it."}</p>}
        {isBusy && (
          <p role="status" className="flex items-center gap-2 text-fg-2">
            <LoaderCircle className="size-4 animate-spin" />
            {latest?.status === "QUEUED" ? "Waiting for a free builder…" : `Building version ${String(latest?.version)}…`}
          </p>
        )}
        {failure !== null && !isBusy && (
          <div className="flex flex-col gap-2">
            <Notice
              actions={onFix && failure.includes("\n") && (
                <Button size="sm" onClick={() => { onFix(failure); onClose(); }}>Fix with AI</Button>
              )}
            >
              {live ? "Publishing failed. The version above is still live." : "Publishing failed."}
            </Notice>
            <pre tabIndex={0} aria-label="Why it failed" className="max-h-40 overflow-auto rounded-xl border border-line p-3 font-mono text-xs wrap-anywhere whitespace-pre-wrap text-fg-2">{failure}</pre>
          </div>
        )}
        {problem && <Notice>{messageOf(problem)}</Notice>}
        {isOwner && state && (
          <div className="flex flex-wrap gap-2">
            <Button look="primary" disabled={isBusy || publish.isPending || !isEmailVerified} onClick={() => { publish.mutate(); }}>
              {live ? (isCurrent ? "Publish again" : `Publish version ${String(version)}`) : "Publish"}
            </Button>
            {live && <Button look="quiet" onClick={() => { setIsAsking(true); }}>Take offline</Button>}
          </div>
        )}
      </div>
      {isAsking && (
        <Confirm
          title="Take the app offline?"
          action="Take offline"
          isPending={unpublish.isPending}
          onConfirm={() => { unpublish.mutate(undefined, { onSettled: () => { setIsAsking(false); } }); }}
          onClose={() => { setIsAsking(false); }}
        >
          Nobody can open it until you publish again. Its address and its data are kept.
        </Confirm>
      )}
    </Dialog>
  );
}
