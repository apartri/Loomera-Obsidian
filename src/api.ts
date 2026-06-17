// Authenticated fetch of GET /api/koreader/highlights via Obsidian's requestUrl
// (bypasses CORS, unlike window.fetch). A run is "clean" ONLY when it is a 200
// with a well-formed { books: [...] } payload; anything else returns ok:false so
// the caller writes nothing and does not advance the since-cursor.

import { requestUrl } from "obsidian";
import type { LoomeraSettings, ServerResponse } from "./types";

export interface FetchOutcome {
  ok: boolean;
  data?: ServerResponse;
  /** Short human reason on failure (never contains the token). */
  reason?: string;
  /** True for connection-level failures (worth trying the fallback URL). */
  network?: boolean;
}

function stripSlash(s: string): string {
  return s.replace(/\/+$/, "");
}

async function tryOne(baseUrl: string, token: string, since: string): Promise<FetchOutcome> {
  const qs = since ? `?since=${encodeURIComponent(since)}` : "";
  const url = `${stripSlash(baseUrl)}/api/koreader/highlights${qs}`;
  let res;
  try {
    res = await requestUrl({
      url,
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      throw: false,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, reason: `network: ${msg}`, network: true };
  }
  if (res.status === 401) return { ok: false, reason: "auth failed (check token)" };
  if (res.status >= 400) return { ok: false, reason: `server ${res.status}` };

  let data: unknown = null;
  try {
    data = res.json;
  } catch {
    data = null;
  }
  if (data == null) {
    try {
      data = JSON.parse(res.text);
    } catch {
      return { ok: false, reason: "non-JSON body" };
    }
  }
  const obj = data as ServerResponse | null;
  if (!obj || !Array.isArray(obj.books)) {
    return { ok: false, reason: "missing books[]" };
  }
  return { ok: true, data: obj };
}

export async function fetchHighlights(
  settings: LoomeraSettings,
  since: string,
): Promise<FetchOutcome> {
  if (!settings.token) return { ok: false, reason: "no token set" };
  const bases = [settings.baseUrl, settings.fallbackUrl]
    .map((b) => (b || "").trim())
    .filter(Boolean);
  if (!bases.length) return { ok: false, reason: "no server URL set" };

  let last: FetchOutcome = { ok: false, reason: "no url" };
  for (const base of bases) {
    const out = await tryOne(base, settings.token, since);
    if (out.ok) return out;
    last = out;
    // Only fall through to the fallback URL on a connection-level failure;
    // an auth/server error would recur identically on the other host.
    if (!out.network) return out;
  }
  return last;
}
