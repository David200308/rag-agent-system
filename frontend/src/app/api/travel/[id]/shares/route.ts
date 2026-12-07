import { backendFetch } from "@/lib/backend-client";
import { BACKEND, authHeader, relayJson, seg } from "@/lib/travelFilesProxy";
import type { NextRequest } from "next/server";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const res = await backendFetch(`${BACKEND}/api/v1/travel/${seg(id)}/shares`, { headers: await authHeader() });
  return relayJson(res);
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const res = await backendFetch(`${BACKEND}/api/v1/travel/${seg(id)}/shares`, {
    method: "POST",
    headers: { "content-type": "application/json", ...await authHeader() },
    body: await req.text(),
  });
  return relayJson(res);
}
