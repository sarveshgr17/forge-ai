import { createHash, type KeyObject, randomBytes } from "node:crypto";
import { DomainError } from "@forge/shared";
import { errors, jwtVerify, SignJWT } from "jose";

export interface JwtConfig {
  privateKey: KeyObject;
  publicKey: KeyObject;
  issuer: string;
  audience: string;
}

const ALGORITHM = "EdDSA";

export function signAccessToken(userId: string, jwt: JwtConfig): Promise<string> {
  return new SignJWT()
    .setProtectedHeader({ alg: ALGORITHM })
    .setSubject(userId)
    .setIssuer(jwt.issuer)
    .setAudience(jwt.audience)
    .setIssuedAt()
    .setExpirationTime("15m")
    .sign(jwt.privateKey);
}

/** Returns the user ID. */
export async function verifyAccessToken(token: string, jwt: JwtConfig): Promise<string> {
  try {
    const { payload } = await jwtVerify<{ sub: string }>(token, jwt.publicKey, {
      algorithms: [ALGORITHM],
      issuer: jwt.issuer,
      audience: jwt.audience,
      requiredClaims: ["sub", "exp"],
    });
    return payload.sub;
  } catch (cause) {
    if (!(cause instanceof errors.JOSEError)) throw cause;
    throw new DomainError("UNAUTHENTICATED", "Invalid or expired access token", { cause });
  }
}

export function createRefreshToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: hashRefreshToken(token) };
}

/** Plain SHA-256 is enough: the token is 256 random bits, so it cannot be guessed. */
export function hashRefreshToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
