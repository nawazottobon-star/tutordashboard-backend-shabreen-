import crypto from "node:crypto";

/**
 * Generates a secure, random hex token for password resets.
 * 
 * @returns An object containing the random hex token and the expiry date (15 minutes from now).
 */
export function generateResetToken() {
  const token = crypto.randomBytes(32).toString("hex");
  const expiry = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes from now

  return { token, expiry };
}
