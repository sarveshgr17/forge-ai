import { type DeployEvent, deployEventSchema, deployResponseSchema } from "@forge/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { useApi } from "../../app/services.ts";
import { messageOf } from "../../lib/http.ts";

export type DeployStep = Exclude<DeployEvent["event"], "ready" | "failed">;

export interface DeployFailure {
  message: string;
  /** What the app printed, if the app is what failed. */
  output?: string | undefined;
}

export type DeployState =
  | { status: "idle"; failure?: DeployFailure }
  /** Without a job until the server has accepted it. */
  | { status: "running"; step: DeployStep; jobId?: string }
  /** The stream ended too early. The deploy itself goes on. */
  | { status: "disconnected"; jobId: string };

export interface Deploy {
  state: DeployState;
  start: () => Promise<void>;
  reconnect: () => Promise<void>;
  /** Ends the preview, or a deploy on its way. Resolves to whether that worked. */
  stop: () => Promise<boolean>;
}

/** Starts deploys and follows their progress. Leaving stops the following, not the deploy. */
export function useDeploy(projectId: string): Deploy {
  const api = useApi();
  const [state, setState] = useState<DeployState>({ status: "idle" });
  const connection = useRef<AbortController>(undefined);
  useEffect(() => () => { connection.current?.abort(); }, []);
  const url = `/api/projects/${projectId}/deploy`;

  const follow = useCallback(async (jobId: string) => {
    const controller = new AbortController();
    connection.current = controller;
    const { signal } = controller;
    try {
      const events = await api.stream(`${url}/${jobId}/stream`, deployEventSchema, { signal });
      for await (const { event, data } of events) {
        if (event === "failed") {
          setState({ status: "idle", failure: { message: data.message, output: data.output } });
          return;
        }
        if (event === "ready") {
          setState({ status: "idle" });
          return;
        }
        setState({ status: "running", step: event, jobId });
      }
    } catch {
      // Told apart from the end of a deploy by the lack of a last event.
    }
    if (!signal.aborted) setState({ status: "disconnected", jobId });
  }, [api, url]);

  const start = useCallback(async () => {
    setState({ status: "running", step: "queued" });
    let jobId: string;
    try {
      ({ jobId } = await api.json(url, deployResponseSchema, { method: "POST" }));
    } catch (error) {
      setState({ status: "idle", failure: { message: messageOf(error) } });
      return;
    }
    setState({ status: "running", step: "queued", jobId });
    await follow(jobId);
  }, [api, url, follow]);

  const jobId = state.status === "idle" ? undefined : state.jobId;
  const stop = useCallback(async () => {
    connection.current?.abort(); // or the last event would call this a failure
    try {
      await api.request(url, { method: "DELETE" });
    } catch (error) {
      setState(jobId === undefined
        ? { status: "idle", failure: { message: messageOf(error) } }
        : { status: "disconnected", jobId });
      return false;
    }
    setState({ status: "idle" });
    return true;
  }, [api, url, jobId]);

  const reconnect = useCallback(async () => {
    if (state.status !== "disconnected") return;
    setState({ status: "running", step: "queued" }); // the stream repeats every step
    await follow(state.jobId);
  }, [state, follow]);

  return { state, start, reconnect, stop };
}
