// Ambient types for Base44's Deno runtime modules, so `tsc` can check entry.ts locally.
// Base44 provides the real modules at deploy time.
declare module "base44:runtime" {
  export const secrets: { get(name: string): string | undefined };
  export function waitUntil(p: Promise<unknown>): void;
}
declare module "npm:@base44/sdk" {
  export function createClientFromRequest(req: Request, opts?: unknown): {
    auth: { me(): Promise<{ id: string; email?: string; role?: string } | null> };
    [k: string]: any;
  };
}
