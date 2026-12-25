import Docker from "dockerode";
import { apiUrl, previewPort, webOrigin } from "./stack.ts";

const HINT = "Run: docker compose up -d --build --wait";

export async function setup(): Promise<void> {
  const ready = await fetch(`${apiUrl}/ready`).then((response) => response.ok, () => false);
  if (!ready) throw new Error(`The API is not ready at ${apiUrl}. ${HINT}`);
  const preview = `http://127.0.0.1:${String(previewPort)}/ready`;
  if (!(await fetch(preview).then((response) => response.ok, () => false))) {
    throw new Error(`The preview proxy is not ready at ${preview}. ${HINT}`);
  }
  if (!(await fetch(webOrigin).then((response) => response.ok, () => false))) {
    throw new Error(`The web app is not ready at ${webOrigin}. ${HINT}`);
  }
  const filters = {
    label: ["com.docker.compose.project=forge-ai", "com.docker.compose.service=runner"],
    health: ["healthy"],
  };
  const runners = await new Docker().listContainers({ filters });
  if (runners.length === 0) throw new Error(`The runner is not healthy. ${HINT}`);
}
