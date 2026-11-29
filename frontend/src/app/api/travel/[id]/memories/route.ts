import { backendFetch } from "@/lib/backend-client";
import { BACKEND, MAX_TRAVEL_FILE_BYTES, authHeader, copyForm, relayJson, seg } from "@/lib/travelFilesProxy";
import type { NextRequest } from "next/server";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const res = await backendFetch(`${BACKEND}/api/v1/travel/${seg(id)}/memories`, {
    headers: await authHeader(),
  });
  return relayJson(res);
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const incoming = await req.formData();
  const original = incoming.get("original");
  if (!(original instanceof File)) return Response.json({ error: "No photo" }, { status: 400 });
  if (original.size > MAX_TRAVEL_FILE_BYTES) {
    return Response.json({ error: "Photo exceeds 8 MB limit" }, { status: 413 });
  }
  const body = copyForm(incoming,
    ["original", "thumb", "width", "height", "caption", "location", "takenDate", "takenTime"]);
  const res = await backendFetch(`${BACKEND}/api/v1/travel/${seg(id)}/memories`, {
    method: "POST",
    headers: await authHeader(),
    body,
  });
  return relayJson(res);
}
