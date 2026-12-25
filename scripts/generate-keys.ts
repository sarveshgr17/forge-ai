// Prints a new Ed25519 signing key for .env. The public key is derived from it.
// Usage: node scripts/generate-keys.ts >> .env
import { generateKeyPairSync } from "node:crypto";

const { privateKey } = generateKeyPairSync("ed25519");
const encoded = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
console.log(`JWT_PRIVATE_KEY=${encoded}`);
