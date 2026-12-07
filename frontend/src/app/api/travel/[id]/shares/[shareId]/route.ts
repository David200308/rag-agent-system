import { backendFetch } from "@/lib/backend-client";
import { BACKEND, authHeader, relayJson, seg } from "@/lib/travelFilesProxy";
import type { NextRequest } from "next/server";

type Ctx = { params: Promise<{ id: string; shareId: string }> };

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id, shareId } = await params;
  const res = await backendFetch(`${BACKEND}/api/v1/travel/${seg(id)}/shares/${seg(shareId)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", ...await authHeader() },
    body: await req.text(),
  });
  return relayJson(res);
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { id, shareId } = await params;
  const res = await backendFetch(`${BACKEND}/api/v1/travel/${seg(id)}/shares/${seg(shareId)}`, {
    method: "DELETE",
    headers: await authHeader(),
  });
  return relayJson(res);
}
