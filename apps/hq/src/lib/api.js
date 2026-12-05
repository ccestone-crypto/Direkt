// Calls a Base44 backend function. invoke() resolves to { data }; errors come back as { error }.
import { base44 } from "@/api/base44Client";

export async function call(fn, action, payload = {}) {
  const res = await base44.functions.invoke(fn, { action, ...payload });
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
