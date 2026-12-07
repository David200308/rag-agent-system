import { backendFetch } from "@/lib/backend-client";
import { BACKEND, authHeader, relayJson, seg } from "@/lib/travelFilesProxy";
import type { NextRequest } from "next/server";

/** Remove a trip someone shared with me from my list. */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const res = await backendFetch(`${BACKEND}/api/v1/travel/${seg(id)}/membership`, {
    method: "DELETE",
    headers: await authHeader(),
  });
  return relayJson(res);
}
