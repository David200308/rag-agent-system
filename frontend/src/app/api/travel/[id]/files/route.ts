import { backendFetch } from "@/lib/backend-client";
import { BACKEND, MAX_TRAVEL_FILE_BYTES, authHeader, relayJson, seg } from "@/lib/travelFilesProxy";
import type { NextRequest } from "next/server";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const res = await backendFetch(`${BACKEND}/api/v1/travel/${seg(id)}/files`, {
    headers: await authHeader(),
  });
  return relayJson(res);
}

export async function POST(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const incoming = await req.formData();
  const file = incoming.get("file");
  if (!(file instanceof File)) return Response.json({ error: "No file" }, { status: 400 });
  if (file.size > MAX_TRAVEL_FILE_BYTES) {
    return Response.json({ error: "File exceeds 8 MB limit" }, { status: 413 });
  }
  const out = new FormData();
  out.append("file", file, file.name);
  const category = incoming.get("category");
  if (typeof category === "string" && category.trim()) out.append("category", category);

  const res = await backendFetch(`${BACKEND}/api/v1/travel/${seg(id)}/files`, {
    method: "POST",
    headers: await authHeader(),
    body: out,
  });
  return relayJson(res);
}
