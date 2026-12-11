import { request } from "@/lib/backend-client";
import { cookies } from "next/headers";

const BACKEND = process.env.BACKEND_URL ?? "http://localhost:8081";

async function authHeaders() {
  const store = await cookies();
  const token = store.get("rag-session")?.value;
  return token ? { authorization: `Bearer ${token}` } : {};
}

export async function POST(_req: Request, { params }: { params: Promise<{ id: string; flightId: string }> }) {
  const { id, flightId } = await params;
  const { statusCode, headers, body } = await request(
    `${BACKEND}/api/v1/travel/${encodeURIComponent(id)}/flights/${encodeURIComponent(flightId)}/refresh`,
    { method: "POST", headers: await authHeaders() },
  );
  const ct = ([] as string[]).concat(headers["content-type"] ?? "application/json")[0] ?? "application/json";
  return new Response(await body.text(), { status: statusCode, headers: { "content-type": ct } });
}
