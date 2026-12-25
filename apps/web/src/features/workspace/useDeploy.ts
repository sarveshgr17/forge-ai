import { type DeployEvent, deployEventSchema, deployResponseSchema } from "@forge/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { useApi } from "../../app/services.ts";
import { messageOf } from "../../lib/http.ts";

export type DeployStep = Exclude<DeployEvent["event"], "ready" | "failed">;

export type DeployState =
  | { status: "idle"; error?: string }
  | { status: "running"; step: DeployStep }
  /** The stream ended too early. The deploy itself goes on. */
  | { status: "disconnected"; jobId: string };

export interface Deploy {
  state: DeployState;
  start: () => Promise<void>;
  reconnect: () => Promise<void>;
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
          setState({ status: "idle", error: data.message });
          return;
        }
        if (event === "ready") {
          setState({ status: "idle" });
          return;
        }
        setState({ status: "running", step: event });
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
      setState({ status: "idle", error: messageOf(error) });
      return;
    }
    await follow(jobId);
  }, [api, url, follow]);

  const reconnect = useCallback(async () => {
    if (state.status !== "disconnected") return;
    setState({ status: "running", step: "queued" }); // the stream repeats every step
    await follow(state.jobId);
  }, [state, follow]);

  return { state, start, reconnect };
}
