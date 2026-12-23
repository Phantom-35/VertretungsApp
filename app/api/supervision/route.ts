import { NextResponse } from "next/server";
import { getSupervisions } from "@/lib/supervision";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Break supervisions for the teacher version; asked only by it. */
export async function GET() {
  const payload = await getSupervisions();
  return NextResponse.json(payload, {
    status: payload.success ? 200 : 503,
    headers: {
      "Cache-Control": payload.success
        ? "public, max-age=0, s-maxage=60, stale-while-revalidate=240"
        : "no-store",
    },
  });
}
