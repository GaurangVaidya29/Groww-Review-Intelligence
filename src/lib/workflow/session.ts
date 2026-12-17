import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { WorkflowError } from "./types.ts";

const cookie = "groww_review_session";
const life = 30 * 24 * 60 * 60;
export const isId = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const signature = (value: string, secret: string) => createHmac("sha256", secret).update(value).digest("hex");

function secret() {
  const value = process.env.SESSION_SECRET;
  if (!value || Buffer.byteLength(value) < 32) throw new WorkflowError(503, "Set SESSION_SECRET to at least 32 characters in .env.");
  return value;
}

export function sessionOwner(request: Request): string | null {
  const value = request.headers.get("cookie")?.split(";").map((item) => item.trim()).find((item) => item.startsWith(`${cookie}=`))?.slice(cookie.length + 1);
  if (!value) return null;
  const [owner, expiry, digest, extra] = value.split(".");
  if (!isId(owner) || extra !== undefined || !/^\d{10,12}$/.test(expiry) || Number(expiry) <= Math.floor(Date.now() / 1000) || !/^[a-f0-9]{64}$/.test(digest)) return null;
  return timingSafeEqual(Buffer.from(digest, "hex"), Buffer.from(signature(`${owner}.${expiry}`, secret()), "hex")) ? owner : null;
}

export function startSession(request: Request): { owner: string; setCookie?: string } {
  const current = sessionOwner(request);
  if (current) return { owner: current };
  const owner = randomUUID();
  const value = `${owner}.${Math.floor(Date.now() / 1000) + life}`;
  return { owner, setCookie: `${cookie}=${value}.${signature(value, secret())}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${life}${new URL(request.url).protocol === "https:" ? "; Secure" : ""}` };
}

export function requireOwner(request: Request): string {
  const owner = sessionOwner(request);
  if (!owner) throw new WorkflowError(404, "This run is unavailable in this browser session.");
  return owner;
}

export function requireSameOrigin(request: Request): void {
  const expected = new URL(request.url);
  const host = request.headers.get("host");
  if (host) {
    // Next.js may normalize the request URL to its internal server hostname.
    if (!/^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])(?::\d{1,5})?$/i.test(host)) throw new WorkflowError(403, "The request must come from the app.");
    try { expected.host = new URL(`${expected.protocol}//${host}`).host; } catch {
      throw new WorkflowError(403, "The request must come from the app.");
    }
  }
  if (request.headers.get("origin") !== expected.origin) throw new WorkflowError(403, "The request must come from the app.");
}
