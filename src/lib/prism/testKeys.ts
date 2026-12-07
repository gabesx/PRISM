// Test-only helper (not imported by application code): a throwaway RSA key in the two PEM formats GitHub may issue, and its base64 form.
import { generateKeyPairSync } from "node:crypto";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
export const PUBLIC_KEY = publicKey;
export const PKCS8_PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
export const PKCS1_PEM = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
export const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
