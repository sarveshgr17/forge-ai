import { AppError } from "@forge/common";
import { jwtVerify } from "jose";

/**
 * Verifies an Authorization: Bearer <jwt> header using HS256 and returns the decimal user id (GW-2, AUTH-3).
 */
export async function verifyBearerToken(
  authHeader: string | undefined,
  secret: string,
): Promise<{ userId: string; email?: string }> {
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
  }

  const token = authHeader.slice("Bearer ".length).trim();
  if (!token) {
    throw new AppError(401, "UNAUTHENTICATED", "Authentication required");
  }

  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
      algorithms: ["HS256"],
    });
    if (typeof payload.sub !== "string" || !/^[1-9]\d*$/.test(payload.sub)) {
      throw new AppError(401, "UNAUTHENTICATED", "Invalid token subject");
    }
    return {
      userId: payload.sub,
      ...(typeof payload.email === "string" ? { email: payload.email } : {}),
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(401, "UNAUTHENTICATED", "Invalid or expired token");
  }
}
