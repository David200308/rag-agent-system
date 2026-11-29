import { backendFetch } from "@/lib/backend-client";
import { BACKEND, MAX_TRAVEL_FILE_BYTES, authHeader, copyForm, relayJson, seg } from "@/lib/travelFilesProxy";
import type { NextRequest } from "next/server";

type Ctx = { params: Promise<{ id: string; memoryId: string; asset: string }> };

const READABLE = new Set(["thumb", "preview", "video", "original"]);
const WRITABLE = new Set(["preview", "video"]);

/** Only these types are ever relayed; anything else becomes an opaque download. */
function safeContentType(asset: string, upstream: string): string {
  if ((asset === "thumb" || asset === "preview") && upstream.startsWith("image/jpeg")) return "image/jpeg";
  if (asset === "video" && upstream.startsWith("video/quicktime")) return "video/quicktime";
  return "application/octet-stream";
}

const url = (id: string, memoryId: string, asset: string) =>
  `${BACKEND}/api/v1/travel/${seg(id)}/memories/${seg(memoryId)}/${asset}`;

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id, memoryId, asset } = await params;
  if (!READABLE.has(asset)) return new Response(null, { status: 404 });

  const res = await backendFetch(url(id, memoryId, asset), { headers: await authHeader() });
  if (!res.ok) return new Response(null, { status: res.status });

  const headers: Record<string, string> = {
    "content-type": safeContentType(asset, res.headers.get("content-type") ?? ""),
    "x-content-type-options": "nosniff",
    "content-security-policy": "sandbox; default-src 'none'",
    "referrer-policy": "no-referrer",
    "cache-control": "private, max-age=3600",
  };
  if (asset === "original") {
    headers["content-disposition"] = res.headers.get("content-disposition") ?? "attachment";
  }
  return new Response(res.body, { status: 200, headers });
}

export async function PUT(req: NextRequest, { params }: Ctx) {
  const { id, memoryId, asset } = await params;
  if (!WRITABLE.has(asset)) return new Response(null, { status: 404 });
  const incoming = await req.formData();
  const file = incoming.get("file");
  if (!(file instanceof File)) return Response.json({ error: "No file" }, { status: 400 });
  if (file.size > MAX_TRAVEL_FILE_BYTES) {
    return Response.json({ error: "File exceeds 8 MB limit" }, { status: 413 });
  }
  const res = await backendFetch(url(id, memoryId, asset), {
    method: "PUT",
    headers: await authHeader(),
    body: copyForm(incoming, ["file", "width", "height"]),
  });
  return relayJson(res);
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { id, memoryId, asset } = await params;
  if (asset !== "video") return new Response(null, { status: 404 });
  const res = await backendFetch(url(id, memoryId, asset), {
    method: "DELETE",
    headers: await authHeader(),
  });
  return relayJson(res);
}
