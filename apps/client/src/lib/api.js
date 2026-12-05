// Calls a Base44 backend function. invoke() resolves to { data }; errors come back as { error }.
import { base44 } from "@/api/base44Client";
import { handleSignedOut } from "@/lib/auth";

export async function call(fn, action, payload = {}) {
  let res;
  try {
    res = await base44.functions.invoke(fn, { action, ...payload });
  } catch (err) {
    // Functions only serve signed-in users. Callers that need the backend can send the visitor to login.
    if (err?.status === 401 || err?.response?.status === 401 || /status code 401/.test(err?.message ?? "")) {
      throw Object.assign(new Error("Sign in to continue."), { needsLogin: true });
    }
    const body = err?.response?.data;
    throw new Error(body?.error ?? err?.message ?? String(err));
  }
  const data = res?.data;
  if (data && typeof data === "object" && "error" in data && Object.keys(data).length === 1) throw new Error(data.error);
  return data;
}

export async function staticJson(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

export const usd = (n, digits = 0) =>
  Number(n ?? 0).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits });

export function downloadText(name, text, type = "text/csv") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** Like call(), but a signed-out visitor is sent to Base44's login and brought back to this page. */
export async function callSignedIn(fn, action, payload = {}) {
  try {
    return await call(fn, action, payload);
  } catch (err) {
    if (err.needsLogin) {
      handleSignedOut();
      throw new Error("This page is for Direkt members. Register your interest and we'll set up your account.");
    }
    throw err;
  }
}
