import { describe, expect, it } from "vitest";
import { codeChallenge, googleAuthUrl, newOAuthState, type OAuthState, oauthCookieName, sameState, signOAuthState, STATE_TTL_SECONDS, verifyOAuthState } from "./oauth-state";
import { createSessionToken } from "../auth/crypto";

const SECRET = "s".repeat(40);
const NOW = Date.parse("2026-11-23T12:00:00Z");

describe("OAuth state cookie", () => {
  it("verifies its own signature until it expires", () => {
    const s = newOAuthState(NOW);
    expect(s.state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(s.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(s.state).not.toBe(s.verifier);
    const cookie = signOAuthState(s, SECRET);
    expect(verifyOAuthState(cookie, SECRET, NOW)).toEqual(s);
    expect(verifyOAuthState(cookie, SECRET, NOW + (STATE_TTL_SECONDS - 1) * 1000)).toEqual(s);
    expect(verifyOAuthState(cookie, SECRET, NOW + STATE_TTL_SECONDS * 1000)).toBeNull();
  });

  it("refuses a tampered, foreign-key or session-token value", () => {
    const s = newOAuthState(NOW);
    const cookie = signOAuthState(s, SECRET);
    const [body, mac] = cookie.split(".");
    const forged = Buffer.from(JSON.stringify({ ...s, exp: s.exp + 9999 })).toString("base64url");
    expect(verifyOAuthState(`${forged}.${mac}`, SECRET, NOW)).toBeNull();
    expect(verifyOAuthState(`${body}.${mac.slice(0, -2)}AA`, SECRET, NOW)).toBeNull();
    expect(verifyOAuthState(cookie, "t".repeat(40), NOW)).toBeNull();
    expect(verifyOAuthState(createSessionToken(SECRET, NOW), SECRET, NOW)).toBeNull();
    for (const bad of [undefined, "", "a.b.c", body]) expect(verifyOAuthState(bad, SECRET, NOW)).toBeNull();
  });

  it("carries the session epoch, reads a state without one as 0, and refuses a malformed one", () => {
    expect(verifyOAuthState(signOAuthState(newOAuthState(NOW, 4), SECRET), SECRET, NOW)?.ep).toBe(4);
    const legacy: Partial<OAuthState> = newOAuthState(NOW);
    delete legacy.ep;
    expect(verifyOAuthState(signOAuthState(legacy as OAuthState, SECRET), SECRET, NOW)?.ep).toBe(0);
    expect(verifyOAuthState(signOAuthState({ ...newOAuthState(NOW), ep: -1 }, SECRET), SECRET, NOW)).toBeNull();
  });

  it("matches state exactly", () => {
    expect(sameState("abc", "abc")).toBe(true);
    expect(sameState("abd", "abc")).toBe(false);
    expect(sameState("", "abc")).toBe(false);
    expect(sameState(null, "abc")).toBe(false);
  });

  it("names the cookie as the session cookie is named", () => {
    expect(oauthCookieName(true)).toBe("__Host-coach_google_oauth");
    expect(oauthCookieName(false)).toBe("coach_google_oauth");
  });

  it("asks Google for the three scopes, offline, with PKCE and the account hint", () => {
    const s = newOAuthState(NOW);
    const url = new URL(googleAuthUrl({ clientId: "fake-client.apps.example", redirectUri: "https://coach.example.test/app/settings/google/callback", state: s, loginHint: "coach@example.com" }));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    const q = url.searchParams;
    expect(q.get("scope")!.split(" ").sort()).toEqual([
      "https://www.googleapis.com/auth/drive",
      "https://www.googleapis.com/auth/gmail.send",
      "https://www.googleapis.com/auth/spreadsheets",
    ]);
    expect(Object.fromEntries(q)).toMatchObject({
      response_type: "code",
      access_type: "offline",
      prompt: "consent",
      state: s.state,
      code_challenge: codeChallenge(s.verifier),
      code_challenge_method: "S256",
      login_hint: "coach@example.com",
    });
    expect(q.get("code_challenge")).not.toBe(s.verifier);
    expect(new URL(googleAuthUrl({ clientId: "x", redirectUri: "https://a.test/cb", state: s })).searchParams.has("login_hint")).toBe(false);
  });
});
