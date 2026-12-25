import { describe, expect, it } from "vitest";
import {
  chatRequestSchema,
  createProjectSchema,
  listSnapshotsSchema,
  loginSchema,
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
