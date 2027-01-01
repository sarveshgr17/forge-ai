// Load test, through Nginx, for about a minute. See k6/compose.yml for how to run it.
import http from "k6/http";
import { check, fail, sleep } from "k6";
import exec from "k6/execution";
import { Counter, Rate } from "k6/metrics";

const BASE = __ENV.BASE_URL || "http://localhost:5173";
const JSON_TYPE = { "content-type": "application/json" };
/** Signing up is limited to 10 a minute for an address, and all of ours come from one. */
const READERS = 2;
const EDITORS = 2;
const CHATTERS = 6; // each may send 10 messages a minute

const committed = new Counter("edits_committed");
const conflicts = new Counter("edit_conflicts");
const conflictRate = new Rate("edit_conflict_rate");
const turns = new Counter("chat_turns_completed");

export const options = {
  scenarios: {
    // Arrival rates, not loops: a slow server must not make the test easier.
    browse: {
      executor: "ramping-arrival-rate", exec: "browse",
      startRate: 10, timeUnit: "1s", preAllocatedVUs: 50, maxVUs: 200,
      stages: [{ target: 50, duration: "15s" }, { target: 50, duration: "35s" }],
    },
    edit: {
      executor: "constant-arrival-rate", exec: "edit",
      rate: 5, timeUnit: "1s", duration: "50s", preAllocatedVUs: 10, maxVUs: 40,
    },
    chat: {
      executor: "constant-arrival-rate", exec: "chat",
      rate: 45, timeUnit: "50s", duration: "50s", preAllocatedVUs: 10, maxVUs: 30,
    },
  },
  thresholds: {
    checks: ["rate>0.99"],
    http_req_failed: ["rate<0.01"],
    dropped_iterations: ["count==0"],
    "http_req_duration{kind:read}": ["p(95)<200", "p(99)<500"],
    "http_req_duration{kind:edit}": ["p(95)<500", "p(99)<1000"],
    // Until the stream starts. The stand-in for the model takes 150 ms for each of its two steps.
    "http_req_waiting{kind:chat}": ["p(95)<500", "p(99)<1000"],
    "http_req_duration{kind:chat}": ["p(95)<2000", "p(99)<3000"],
    chat_turns_completed: ["count>40"],
  },
  summaryTrendStats: ["avg", "med", "p(95)", "p(99)", "max"],
};

const params = (token, kind) => ({
  headers: { ...JSON_TYPE, authorization: `Bearer ${token}` },
  tags: { kind, name: kind }, // not the URLs, which hold IDs
});

function signUp(name) {
  const body = JSON.stringify({
    email: `k6-${name}-${Date.now()}@example.com`, name: "k6", password: "correct horse battery",
  });
  for (let attempt = 0; attempt < 8; attempt++) {
    const response = http.post(`${BASE}/api/auth/signup`, body, {
      headers: JSON_TYPE, tags: { kind: "setup", name: "setup" }, responseCallback: http.expectedStatuses(201, 429, 503),
    });
    if (response.status === 201) return response.json("accessToken");
    if (![429, 503].includes(response.status)) fail(`Could not sign up: ${response.status} ${response.body}`);
    // An earlier run has used up the minute, or Nginx has not found a new API yet.
    sleep(response.status === 429 ? 10 : 2);
  }
  return fail("Could not sign up");
}

function createUser(name) {
  const token = signUp(name);
  const response = http.post(`${BASE}/api/projects`, JSON.stringify({ name }), params(token, "setup"));
  if (response.status !== 201) fail(`No project: ${response.status} ${response.body}`);
  return { token, project: `${BASE}/api/projects/${response.json("id")}` };
}

const createUsers = (kind, count) => Array.from({ length: count }, (_, i) => createUser(`${kind}-${i}`));

export function setup() {
  if (__ENV.FAKE_MODEL !== "true") fail("This would talk to a real model. See k6/compose.yml");
  const users = {
    readers: createUsers("reader", READERS),
    editors: createUsers("editor", EDITORS),
    chatters: createUsers("chatter", CHATTERS),
  };
  // One turn, to be sure: the API may have been restarted with a real key.
  const { token, project } = users.readers[0];
  const reply = http.post(`${project}/chat/stream`, JSON.stringify({ message: "Hi" }), params(token, "setup"));
  if (!/event: snapshot/.test(reply.body) || !/"delta":"updated "/.test(reply.body)) {
    fail(`Not the stand-in for the model: ${reply.status} ${reply.body}`);
  }
  return users;
}

const pick = (users) => users[exec.scenario.iterationInTest % users.length];
const isOk = { "is 200": ({ status }) => status === 200 };

export function browse({ readers }) {
  const { token, project } = pick(readers);
  const responses = http.batch([
    ["GET", `${BASE}/api/projects`, null, params(token, "read")],
    ["GET", `${project}/files`, null, params(token, "read")],
    ["GET", `${project}/files/content?path=src%2FApp.tsx`, null, params(token, "read")],
  ]);
  for (const response of responses) check(response, isOk);
}

/** Two people never save the same project at once here, except by chance, which is a 409. */
export function edit({ editors }) {
  const { token, project } = pick(editors);
  const files = http.get(`${project}/files`, params(token, "read"));
  const body = JSON.stringify({
    path: `src/k6-${exec.vu.idInTest}.ts`,
    content: `export const at = ${Date.now()};\n`,
    baseSnapshotId: files.json("id"),
  });
  const response = http.put(`${project}/files`, body, {
    ...params(token, "edit"), responseCallback: http.expectedStatuses(200, 201),
  });
  const saved = check(response, { "edit committed": ({ status }) => status === 200 || status === 201 });
  committed.add(saved ? 1 : 0);
  conflicts.add(response.status === 409 ? 1 : 0);
  conflictRate.add(response.status === 409);
}

export function chat({ chatters }) {
  const { token, project } = pick(chatters);
  const response = http.post(`${project}/chat/stream`, JSON.stringify({ message: "Change it" }), params(token, "chat"));
  const isDone = check(response, {
    "the turn is saved": ({ status, body }) => status === 200 && /event: snapshot/.test(body),
  });
  if (isDone) turns.add(1);
}

export function teardown({ readers, editors, chatters }) {
  for (const { token, project } of [...readers, ...editors, ...chatters]) {
    // Without a content type, because there is no content.
    http.del(project, null, { headers: { authorization: `Bearer ${token}` }, tags: { kind: "setup", name: "setup" } });
  }
}
