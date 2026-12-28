import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Collections, DATA_FILE } from "@forge/shared";

export const CLIENT_PATH = "src/lib/forge.ts";
const CLIENT = readFileSync(join(import.meta.dirname, "../../../templates/backend/forge.ts"), "utf8");

/** What gives an app its database and sign-in. */
export const backendFiles = (collections: Collections) => [
  { path: DATA_FILE, content: `${JSON.stringify({ collections }, null, 2)}\n` },
  { path: CLIENT_PATH, content: CLIENT },
];

/** Told to the model only once it needs it, so that other turns do not pay for it. */
export const BACKEND_GUIDE = `The app now has a database and accounts. ${CLIENT_PATH} exports:
- auth.me() gives { id, email, name } or null. auth.signUp({ email, password, name? }) and auth.signIn({ email, password }) give the user and sign them in. auth.signOut(). Passwords need at least 10 characters.
- collection<T>("name") has list({ before?, limit? }) (newest first, at most 200), add(data), update(id, changes) and remove(id). Items are { id, data, ownerId, ownerName, isMine, createdAt, updatedAt }: your own fields are in data, which must be a plain object of up to 64 KB.
Everything returns a promise. Errors are ForgeError with a code and a message that can be shown to the user.
Show loading and error states, and forms to sign up and sign in unless every collection is public to read or an inbox. Call auth.me() when the app starts. Do not keep the same data in localStorage. Nothing updates by itself, so load again after changes. There is no email, payment, file upload or custom server code. The preview and the published app have separate data and accounts. The owner sees all of it in the Data tab of Forge.ai.`;
