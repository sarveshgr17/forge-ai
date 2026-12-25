import { hash, verify } from "@node-rs/argon2";

// OWASP's minimum for Argon2id, which is this library's default algorithm.
const OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

let unknownUserHash: Promise<string> | undefined;

/**
 * Pass `undefined` for an unknown user: a hash is still checked, so the response time does
 * not reveal whether the account exists.
 */
export async function verifyPassword(
  passwordHash: string | undefined,
  password: string,
): Promise<boolean> {
  if (passwordHash !== undefined) return verify(passwordHash, password);
  unknownUserHash ??= hashPassword("no such user");
  await verify(await unknownUserHash, password);
  return false;
}
