import { backendFetch } from "@/lib/backend-client";
import { BACKEND, authHeader, relayJson } from "@/lib/travelFilesProxy";

/** Trips other users have shared with the signed-in user. */
export async function GET() {
  const res = await backendFetch(`${BACKEND}/api/v1/travel/shared`, { headers: await authHeader() });
  return relayJson(res);
}
