import { cookies } from "next/headers";

export const BACKEND = process.env.BACKEND_URL ?? "http://localhost:8081";
export const MAX_TRAVEL_FILE_BYTES = 8 * 1024 * 1024;

export async function authHeader(): Promise<Record<string, string>> {
  const store = await cookies();
  const t = store.get("rag-session")?.value;
  return t ? { authorization: `Bearer ${t}` } : {};
}

/** Path params are user-controlled — encode so they can't add path segments upstream. */
export const seg = (s: string) => encodeURIComponent(s);

export async function relayJson(res: Response): Promise<Response> {
  const ct = res.headers.get("content-type") ?? "application/json";
  return new Response(res.status === 204 ? null : await res.text(), {
    status: res.status,
    headers: { "content-type": ct },
  });
}

/** Re-builds a multipart body from the browser's form, keeping only the listed fields. */
export function copyForm(incoming: FormData, allowed: string[]): FormData {
  const out = new FormData();
  for (const key of allowed) {
    const v = incoming.get(key);
    if (v instanceof File) out.append(key, v, v.name);
    else if (typeof v === "string" && v !== "") out.append(key, v);
  }
  return out;
}
