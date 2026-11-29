import { backendFetch } from "@/lib/backend-client";
import { BACKEND, authHeader, seg } from "@/lib/travelFilesProxy";
import type { NextRequest } from "next/server";

type Ctx = { params: Promise<{ id: string; fileId: string }> };

function safeContentType(upstream: string): string {
  if (upstream.startsWith("application/pdf")) return "application/pdf";
  if (upstream.startsWith("text/plain")) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

/**
 * Raw bytes for the preview. The backend only ever answers application/pdf or text/plain;
 * anything else is coerced to an opaque download so this origin never renders uploaded HTML.
 */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id, fileId } = await params;
  const res = await backendFetch(
    `${BACKEND}/api/v1/travel/${seg(id)}/files/${seg(fileId)}/content`,
    { headers: await authHeader() },
  );
  if (!res.ok) return new Response(null, { status: res.status });

  const ct = safeContentType(res.headers.get("content-type") ?? "");

  return new Response(res.body, {
    status: 200,
    headers: {
      "content-type": ct,
      "content-disposition": res.headers.get("content-disposition") ?? "attachment",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox; default-src 'none'",
      "referrer-policy": "no-referrer",
      "cache-control": "private, no-store",
    },
  });
}
