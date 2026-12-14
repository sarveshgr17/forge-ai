import { SignJWT } from "jose";

/**
 * Signs an HS256 JWT with { sub, email } and 7-day expiry (AUTH-3).
 */
export async function signAccessToken(
  user: { id: number; email: string },
  secret: string,
): Promise<string> {
  return new SignJWT({ email: user.email })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(user.id))
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(new TextEncoder().encode(secret));
}
