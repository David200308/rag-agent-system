import { backendFetch } from "@/lib/backend-client";
import { BACKEND, authHeader, relayJson } from "@/lib/travelFilesProxy";

export async function GET() {
  const res = await backendFetch(`${BACKEND}/api/v1/travel/file-categories`, {
    headers: await authHeader(),
  });
  return relayJson(res);
}
