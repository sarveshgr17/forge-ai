import { connect } from "node:net";
import { services } from "./config.ts";

function isListening(url: string, defaultPort: number): Promise<boolean> {
  const { hostname, port } = new URL(url);
  return new Promise((resolve) => {
    const socket = connect({
      host: hostname,
      port: port === "" ? defaultPort : Number(port),
      timeout: 2000,
    });
    const finish = (listening: boolean) => {
      socket.destroy();
      resolve(listening);
    };
    socket.once("connect", () => { finish(true); });
    socket.once("timeout", () => { finish(false); });
    socket.once("error", () => { finish(false); });
  });
}

export async function setup(): Promise<void> {
  const checks = await Promise.all([
    isListening(services.databaseUrl, 5432).then((up) => (up ? [] : ["Postgres"])),
    isListening(services.redisUrl, 6379).then((up) => (up ? [] : ["Redis"])),
    isListening(services.s3.endpoint, 80).then((up) => (up ? [] : ["RustFS"])),
  ]);
  const down = checks.flat();
  if (down.length > 0) {
    throw new Error(`Not reachable: ${down.join(", ")}. Run: docker compose up -d --wait`);
  }
}
