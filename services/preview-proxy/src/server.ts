import { createServer as createHttpServer, type Server } from "node:http";
import { evaluateHealth, type HealthCheckFn } from "@forge/common/server";

export interface PreviewProxyDeps {
  checkRedis: HealthCheckFn;
}

export function createServer(deps: PreviewProxyDeps): Server {
  return createHttpServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];

    if (req.method === "GET" && path === "/livez") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", service: "preview-proxy" }));
      return;
    }

    if (req.method === "GET" && path === "/health") {
      void evaluateHealth("preview-proxy", { redis: deps.checkRedis }).then((result) => {
        res.writeHead(result.httpStatus, { "content-type": "application/json" });
        res.end(JSON.stringify(result.body));
      });
      return;
    }

    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Preview not running");
  });
}
