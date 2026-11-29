import { backendFetch } from "@/lib/backend-client";
import { BACKEND, authHeader, relayJson, seg } from "@/lib/travelFilesProxy";
import type { NextRequest } from "next/server";

type Ctx = { params: Promise<{ id: string; fileId: string }> };

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id, fileId } = await params;
  const res = await backendFetch(`${BACKEND}/api/v1/travel/${seg(id)}/files/${seg(fileId)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", ...await authHeader() },
    body: await req.text(),
  });
  return relayJson(res);
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { id, fileId } = await params;
  const res = await backendFetch(`${BACKEND}/api/v1/travel/${seg(id)}/files/${seg(fileId)}`, {
    method: "DELETE",
    headers: await authHeader(),
  });
  return relayJson(res);
}
