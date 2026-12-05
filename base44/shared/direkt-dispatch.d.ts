// Types for the generated bundle (source: base44/src/direkt-dispatch.ts).
export interface HandleContext {
  trafficKeys?: { google?: string; tomtom?: string };
}
export function handle(body: unknown, ctx?: HandleContext): Promise<unknown>;
