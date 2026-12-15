import { backendFetch } from "@/lib/backend-client";
import { BACKEND, authHeader, relayJson, seg } from "@/lib/travelFilesProxy";
import type { NextRequest } from "next/server";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Raw bytes of a sandbox file. Sandbox content is untrusted, so it is always an opaque
 * download here; the client decides how to preview it from the file name.
 */
export async function GET(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const path = req.nextUrl.searchParams.get("path") ?? "";
  const res = await backendFetch(
    `${BACKEND}/api/v1/sandboxes/${seg(id)}/files/content?path=${encodeURIComponent(path)}`,
    { headers: await authHeader(), cache: "no-store" },
  );
  if (!res.ok) return relayJson(res);

  return new Response(res.body, {
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": "attachment",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox; default-src 'none'",
      "cache-control": "private, no-store",
    },
  });
}
