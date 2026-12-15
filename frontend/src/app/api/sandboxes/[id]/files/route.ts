import { backendFetch } from "@/lib/backend-client";
import { BACKEND, authHeader, relayJson, seg } from "@/lib/travelFilesProxy";
import type { NextRequest } from "next/server";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const path = req.nextUrl.searchParams.get("path") ?? "/workspace";
  return relayJson(await backendFetch(
    `${BACKEND}/api/v1/sandboxes/${seg(id)}/files?path=${encodeURIComponent(path)}`,
    { headers: await authHeader(), cache: "no-store" },
  ));
}
