/**
 * App-wrapper (Capacitor) support. The native build is `vite build --mode native` with
 * VITE_NATIVE=1 and VITE_API_BASE=https://gifts.nielsonlife.com; the web build leaves both unset
 * and keeps cookie sessions on relative /api URLs.
 */
export const IS_NATIVE = import.meta.env.VITE_NATIVE === "1";
export const API_BASE: string = import.meta.env.VITE_API_BASE ?? "";

const TOKEN_KEY = "gl.token";

// v1 keeps the bearer token in the app's own sandboxed storage; moving it to the iOS Keychain
// (a secure-storage plugin) is a listed hardening step in STUDIO_NOTES.md.
export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}
export function setToken(token: string): void {
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    /* storage unavailable: the session just won't persist */
  }
}
export function clearToken(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
}
