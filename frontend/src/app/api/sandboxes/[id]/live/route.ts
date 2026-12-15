import { backendFetch } from "@/lib/backend-client";
import { BACKEND, authHeader, seg } from "@/lib/travelFilesProxy";
import type { NextRequest } from "next/server";

type Ctx = { params: Promise<{ id: string }> };

/** Proxies the sandbox's live activity (SSE). Closing the browser's stream closes the upstream one. */
export async function GET(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const upstream = await backendFetch(`${BACKEND}/api/v1/sandboxes/${seg(id)}/live`, {
    headers: { accept: "text/event-stream", ...(await authHeader()) },
    signal: req.signal,
    cache: "no-store",
  });
  if (!upstream.ok) return new Response(null, { status: upstream.status });

  return new Response(upstream.body, {
    headers: {
      "content-type": "text/event-stream",
      // no-transform keeps compression from buffering events
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    },
  });
}
