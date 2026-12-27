import { describe, expect, it } from "vitest";
import {
  type ChatEvent,
  chatEventSchema,
  type DeployEvent,
  deployEventSchema,
} from "../src/index.ts";

const id = "0193f0e0-7c00-7000-8000-000000000000";
const overTheWire = (event: unknown): unknown => JSON.parse(JSON.stringify(event));

const chatEvents: ChatEvent[] = [
  { event: "message", data: { delta: "Hello\n\ndata: 👋" } },
  { event: "reasoning", data: { delta: "**Plan**\n\nRead first." } },
  { event: "reasoning", data: { delta: "Then write.", step: 2 } },
  { event: "tool", data: { toolCallId: "call_1", name: "write_file", status: "started" } },
  { event: "tool", data: { toolCallId: "call_1", name: "write_file", status: "completed" } },
  { event: "tool", data: { toolCallId: "call_2", name: "read_files", status: "failed" } },
  // What a call that failed asked for can be anything.
  { event: "tool", data: { toolCallId: "call_3", name: "write_file", status: "failed", step: 1, paths: ["../x"] } },
  { event: "check", data: { status: "started", step: 3 } },
  { event: "check", data: { status: "failed", step: 3 } },
  { event: "retry", data: { step: 3, replyLength: 0 } },
  { event: "usage", data: { tokens: 84_210 } },
  { event: "file", data: { action: "write", path: "src/App.tsx", content: "" } },
  { event: "file", data: { action: "delete", path: "src/old.ts" } },
  { event: "snapshot", data: { snapshotId: id, version: 2 } },
  { event: "error", data: { code: "QUOTA_EXCEEDED", message: "Daily limit reached" } },
];

const deployEvents: DeployEvent[] = [
  { event: "queued", data: {} },
  { event: "provisioning", data: {} },
  { event: "syncing", data: {} },
  { event: "installing", data: {} },
  { event: "ready", data: { slug: "abcdefghijkl012345678901" } },
  { event: "failed", data: { code: "DEPLOY_FAILED", message: "npm install failed" } },
];

describe("chatEventSchema", () => {
  it.each(chatEvents)("round-trips $event", (event) => {
    expect(chatEventSchema.parse(overTheWire(event))).toEqual(event);
  });

  it("has a round-trip case for every event type", () => {
    const tested = new Set(chatEvents.map(({ event }) => event));
    const defined = chatEventSchema.options.map((option) => option.shape.event.value);
    expect([...tested].sort()).toEqual([...defined].sort());
  });

  it.each([
    ["unknown type", { event: "ping", data: {} }],
    ["missing type", { data: { delta: "x" } }],
    ["another type's data", { event: "message", data: { snapshotId: id, version: 1 } }],
    ["unknown error code", { event: "error", data: { code: "NOPE", message: "x" } }],
    ["unsafe file path", { event: "file", data: { action: "delete", path: "../x" } }],
    ["write without content", { event: "file", data: { action: "write", path: "a.ts" } }],
    ["unknown check status", { event: "check", data: { status: "maybe", step: 1 } }],
    ["negative usage", { event: "usage", data: { tokens: -1 } }],
    ["step 0", { event: "reasoning", data: { delta: "x", step: 0 } }],
    ["version 0", { event: "snapshot", data: { snapshotId: id, version: 0 } }],
  ])("rejects %s", (_label, event) => {
    expect(chatEventSchema.safeParse(event).success).toBe(false);
  });
});

describe("deployEventSchema", () => {
  it.each(deployEvents)("round-trips $event", (event) => {
    expect(deployEventSchema.parse(overTheWire(event))).toEqual(event);
  });

  it("has a round-trip case for every event type", () => {
    const tested = new Set(deployEvents.map(({ event }) => event));
    const defined = deployEventSchema.options.map((option) => option.shape.event.value);
    expect([...tested].sort()).toEqual([...defined].sort());
  });

  it.each([
    ["unknown type", { event: "exploded", data: {} }],
    ["malformed slug", { event: "ready", data: { slug: "short" } }],
  ])("rejects %s", (_label, event) => {
    expect(deployEventSchema.safeParse(event).success).toBe(false);
  });
});
