// Base44 backend function `direkt-dispatch`. Thin wrapper: auth + secrets here,
// all logic in base44/shared/direkt-dispatch.js (built from lib/ by `npm run build:base44`).
// Rebuild and redeploy (`base44 functions deploy direkt-dispatch`) after changing lib/.

import { createClientFromRequest } from "npm:@base44/sdk";
import { secrets } from "base44:runtime";
import { handle } from "../../shared/direkt-dispatch.js";

export default async function (req: Request): Promise<Response> {
  if (req.method !== "POST") return Response.json({ error: "POST { action, ... }" }, { status: 405 });

  // Only signed-in app users. Calls from the app via base44.functions.invoke carry the user.
  const base44 = createClientFromRequest(req);
  const user = await base44.auth.me().catch(() => null);
  if (!user) return Response.json({ error: "Sign in required" }, { status: 401 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Body must be JSON" }, { status: 400 });
  }

  try {
    // Secrets must be read inside the handler (they're undefined at module load).
    const result = await handle(body, {
      trafficKeys: { google: secrets.get("GOOGLE_MAPS_API_KEY"), tomtom: secrets.get("TOMTOM_API_KEY") },
    });
    return Response.json(result);
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}
