import { describe, expect, it } from "vitest";
import {
  chatMessageSchema,
  chatRequestSchema,
  createProjectSchema,
  dailyUsageSchema,
  listSnapshotsSchema,
  loginSchema,
  MAX_THINK_STEPS,
  MAX_TURN_STEPS,
  ranOutOfSteps,
  saveFileSchema,
  signupSchema,
} from "../src/index.ts";

const signup = { email: "ada@example.com", name: "Ada", password: "correct-horse" };
const chars = (length: number) => "x".repeat(length);

describe("signupSchema", () => {
  it("trims and lowercases the email", () => {
    expect(signupSchema.parse({ ...signup, email: "  Ada@Example.COM " }).email).toBe(
      "ada@example.com",
    );
  });

  it.each(["", "ada", "ada@", "@example.com", `${chars(250)}@example.com`])(
    "rejects the email %j",
    (email) => {
      expect(signupSchema.safeParse({ ...signup, email }).success).toBe(false);
    },
  );

  it.each([
    [9, false],
    [10, true],
    [72, true],
    [73, false],
  ])("password of %i characters: valid=%s", (length, valid) => {
    expect(signupSchema.safeParse({ ...signup, password: chars(length) }).success).toBe(valid);
  });

  it.each([
    [0, false],
    [1, true],
    [50, true],
    [51, false],
  ])("name of %i characters: valid=%s", (length, valid) => {
    expect(signupSchema.safeParse({ ...signup, name: chars(length) }).success).toBe(valid);
  });

  it("rejects a blank name", () => {
    expect(signupSchema.safeParse({ ...signup, name: "   " }).success).toBe(false);
  });

  it("rejects control characters in a name", () => {
    expect(signupSchema.safeParse({ ...signup, name: "a\u0000b" }).success).toBe(false);
  });

  it("does not alter the password", () => {
    const password = "  Spaces And CASE  ";
    expect(signupSchema.parse({ ...signup, password }).password).toBe(password);
  });
});

describe("loginSchema", () => {
  it("lowercases the email", () => {
    expect(loginSchema.parse({ email: "ADA@example.com", password: "x" }).email).toBe(
      "ada@example.com",
    );
  });

  it("accepts a password below the signup minimum, so login fails as bad credentials", () => {
    expect(loginSchema.safeParse({ email: signup.email, password: "short" }).success).toBe(true);
  });
});

describe("chatRequestSchema", () => {
  it.each([
    [0, false],
    [1, true],
    [8000, true],
    [8001, false],
  ])("message of %i characters: valid=%s", (length, valid) => {
    expect(chatRequestSchema.safeParse({ message: chars(length) }).success).toBe(valid);
  });

  it.each(["a\0b", "\ud800"])("rejects text that cannot be stored: %j", (message) => {
    expect(chatRequestSchema.safeParse({ message }).success).toBe(false);
  });
});

describe("chatMessageSchema", () => {
  const id = "0193f0e0-7c00-7000-8000-000000000000";
  const message = {
    id, turnId: id, seq: 2, role: "ASSISTANT", status: "COMPLETED", content: "Done.",
    authorId: null, snapshotId: id, createdAt: "2026-12-27T12:00:00.000Z",
  };

  it("accepts a message without its tool calls, as an older server sends it", () => {
    expect(chatMessageSchema.parse(message)).toEqual(message);
  });

  it("accepts what a turn cost, and how its checks went", () => {
    const full = { ...message, isThink: true, tokens: 84_210, checks: [{ status: "failed", step: 2 }, { status: "passed", step: 3 }] };
    expect(chatMessageSchema.parse(full)).toEqual(full);
  });

  it("accepts tool calls with and without a step", () => {
    const toolCalls = [
      { name: "read_files", paths: ["a.ts"], status: "completed" },
      { name: "write_file", paths: ["../x"], status: "failed", step: 2 },
    ];
    const full = { ...message, toolCalls, snapshotVersion: 2 };
    expect(chatMessageSchema.parse(full)).toEqual(full);
  });
});

describe("chatRequestSchema, thinking", () => {
  it("is optional, so that older clients still work", () => {
    expect(chatRequestSchema.parse({ message: "Hi" })).toEqual({ message: "Hi" });
    expect(chatRequestSchema.parse({ message: "Hi", think: true }).think).toBe(true);
    expect(chatRequestSchema.safeParse({ message: "Hi", think: "yes" }).success).toBe(false);
  });
});

describe("ranOutOfSteps", () => {
  it.each([
    [MAX_TURN_STEPS - 1, false, false],
    [MAX_TURN_STEPS, false, true],
    [MAX_TURN_STEPS, true, false],
    [MAX_THINK_STEPS, true, true],
  ])("tools in step %i, thinking: %s -> %s", (step, isThink, expected) => {
    expect(ranOutOfSteps([{ step: 1 }, { step }], isThink)).toBe(expected);
  });

  it("does not count calls without a step", () => {
    expect(ranOutOfSteps([{}])).toBe(false);
  });
});

describe("dailyUsageSchema", () => {
  it.each([undefined, { used: 1, limit: 3 }, { used: 7, limit: null }])("accepts the think messages %j", (think) => {
    const usage = { usedTokens: 1, limitTokens: 2, ...(think && { think }) };
    expect(dailyUsageSchema.parse(usage)).toEqual(usage);
  });
});

describe("createProjectSchema", () => {
  it.each([
    [0, false],
    [1, true],
    [100, true],
    [101, false],
  ])("name of %i characters: valid=%s", (length, valid) => {
    expect(createProjectSchema.safeParse({ name: chars(length) }).success).toBe(valid);
  });

  it("rejects control characters", () => {
    expect(createProjectSchema.safeParse({ name: "a\u0000b" }).success).toBe(false);
  });
});

describe("saveFileSchema", () => {
  const save = {
    path: "src/App.tsx",
    content: "",
    baseSnapshotId: "0193f0e0-7c00-7000-8000-000000000000",
  };

  it("accepts an empty file", () => {
    expect(saveFileSchema.parse(save)).toEqual(save);
  });

  it("requires the base snapshot", () => {
    expect(saveFileSchema.safeParse({ ...save, baseSnapshotId: undefined }).success).toBe(false);
  });

  it("rejects an unsafe path", () => {
    expect(saveFileSchema.safeParse({ ...save, path: "../secret" }).success).toBe(false);
  });

  it("rejects content that is not valid Unicode", () => {
    expect(saveFileSchema.safeParse({ ...save, content: "\ud800" }).success).toBe(false);
    expect(saveFileSchema.safeParse({ ...save, content: "👋" }).success).toBe(true);
  });
});

describe("listSnapshotsSchema", () => {
  it("reads numbers from a query string and defaults to 50", () => {
    expect(listSnapshotsSchema.parse({})).toEqual({ limit: 50 });
    expect(listSnapshotsSchema.parse({ before: "7", limit: "100" })).toEqual({ before: 7, limit: 100 });
  });

  it.each([{ limit: "0" }, { limit: "101" }, { before: "0" }, { before: "1.5" }, { before: "x" }])(
    "rejects %j",
    (query) => {
      expect(listSnapshotsSchema.safeParse(query).success).toBe(false);
    },
  );
});
