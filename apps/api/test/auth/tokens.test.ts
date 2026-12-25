import { generateKeyPairSync, randomUUID } from "node:crypto";
import { decodeJwt, decodeProtectedHeader, SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { errorCode, signup, startApp, testConfig } from "../helpers.ts";

const { issuer, audience, privateKey, publicKey } = testConfig.jwt;

const startProbe = () =>
  startApp((app) => {
    app.get("/probe", { onRequest: app.authenticate }, (request) => ({ userId: request.userId }));
  });

const valid = (alg = "EdDSA") =>
  new SignJWT()
    .setProtectedHeader({ alg })
    .setSubject(randomUUID())
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime("5m");

const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const claims = () => ({
  sub: randomUUID(),
  iss: issuer,
  aud: audience,
  exp: Math.floor(Date.now() / 1000) + 300,
});

describe("access tokens", () => {
  it("are EdDSA, last 15 minutes and identify the user", async () => {
    const app = await startProbe();
    const { accessToken, user } = await signup(app);
    expect(decodeProtectedHeader(accessToken).alg).toBe("EdDSA");
    const { iss, aud, sub, iat = 0, exp } = decodeJwt(accessToken);
    expect({ iss, aud, sub, exp }).toEqual({ iss: issuer, aud: audience, sub: user.id, exp: iat + 900 });

    const response = await app.inject({
      url: "/probe",
      headers: { authorization: `Bearer ${accessToken}` },
    });
    expect(response.json()).toEqual({ userId: user.id });
  });

  // Proves the rejections below are caused by the one thing each of them changes.
  it("accepts the unmodified control token", async () => {
    const app = await startProbe();
    const token = await valid().sign(privateKey);
    const response = await app.inject({ url: "/probe", headers: { authorization: `Bearer ${token}` } });
    expect(response.statusCode).toBe(200);
  });

  it.each<[string, () => string | Promise<string>]>([
    ["wrong iss", () => valid().setIssuer("someone-else").sign(privateKey)],
    ["wrong aud", () => valid().setAudience("someone-else").sign(privateKey)],
    ["expired", () => valid().setExpirationTime("-1m").sign(privateKey)],
    ["another Ed25519 key", () => valid().sign(generateKeyPairSync("ed25519").privateKey)],
    [
      "no exp",
      () =>
        new SignJWT({ sub: randomUUID(), iss: issuer, aud: audience })
          .setProtectedHeader({ alg: "EdDSA" })
          .sign(privateKey),
    ],
    [
      "no sub",
      () =>
        new SignJWT({ iss: issuer, aud: audience })
          .setProtectedHeader({ alg: "EdDSA" })
          .setExpirationTime("5m")
          .sign(privateKey),
    ],
    ["alg none", () => `${base64url({ alg: "none" })}.${base64url(claims())}.`],
    [
      "HS256 keyed with the public key",
      () =>
        valid("HS256").sign(publicKey.export({ format: "der", type: "spki" })),
    ],
    [
      "RS256",
      () =>
        valid("RS256").sign(generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey),
    ],
    ["garbage", () => "not-a-token"],
  ])("rejects %s", async (_case, makeToken) => {
    const app = await startProbe();
    const response = await app.inject({
      url: "/probe",
      headers: { authorization: `Bearer ${await makeToken()}` },
    });
    expect(response.statusCode).toBe(401);
    expect(errorCode(response)).toBe("UNAUTHENTICATED");
  });

  it("rejects a missing header and a non-Bearer scheme", async () => {
    const app = await startProbe();
    const token = await valid().sign(privateKey);
    expect((await app.inject("/probe")).statusCode).toBe(401);
    const basic = await app.inject({ url: "/probe", headers: { authorization: `Basic ${token}` } });
    expect(basic.statusCode).toBe(401);
  });
});
