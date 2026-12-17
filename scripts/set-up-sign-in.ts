/**
 * Prints the environment values for coach sign-in. Nothing is written to disk. Usage:
 *   npm run auth:setup
 * The password is typed at a hidden prompt, so it does not land in shell history. For scripted use,
 * COACH_SETUP_PASSWORD is also accepted (prefix the command with a space so history skips it).
 * Add the TOTP secret (or the otpauth:// URL as a QR code) to an authenticator app, then store the values
 * in the hosting provider's environment settings or a local .env.local that is never committed.
 * The hash is made at the current scrypt parameters (N = 2^17, src/lib/auth/crypto.ts); a hash made earlier at
 * N = 2^15 still verifies, so re-making it is a matter of running this again with the same password.
 */
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { base32Encode, hashPassword } from "../src/lib/auth/crypto";

const MIN_PASSWORD_LENGTH = 12;

/** Reads one line from the terminal without echoing it. */
function promptHidden(question: string): Promise<string> {
  process.stderr.write(question);
  const muted = new Writable({ write: (_chunk, _enc, done) => done() });
  const rl = createInterface({ input: process.stdin, output: muted, terminal: true });
  return new Promise((resolve) => {
    rl.question("", (answer) => {
      rl.close();
      process.stderr.write("\n");
      resolve(answer);
    });
  });
}

async function main() {
  const password = process.env.COACH_SETUP_PASSWORD ?? (await promptHidden("Coach password: "));
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`the password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  const hash = await hashPassword(password);
  const totpSecret = base32Encode(randomBytes(20));
  const label = encodeURIComponent("Coach app");
  const otpauth = `otpauth://totp/${label}:coach?secret=${totpSecret}&issuer=${label}&algorithm=SHA1&digits=6&period=30`;

  // Next expands `$` in .env files, so the hash needs each `$` escaped there; dashboards take it raw.
  console.log(`COACH_PASSWORD_HASH=${hash.replaceAll("$", "\\$")}`);
  console.log(`COACH_TOTP_SECRET=${totpSecret}`);
  console.log(`AUTH_SECRET=${randomBytes(32).toString("base64url")}`);
  console.log("");
  console.log(`Raw password hash (hosting dashboards, no escaping): ${hash}`);
  console.log(`Authenticator URL: ${otpauth}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
