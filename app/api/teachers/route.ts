import { NextResponse } from "next/server";
import { blockedTeachers } from "@/lib/blocked-teachers";
import { getPushStore } from "@/lib/push/store";
import { foundTeachers } from "@/lib/push/teacher-codes";
import { teacherChoices } from "@/lib/teachers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The abbreviations to choose from: the fixed list and those found in the
 * plan, without the blocked ones. These are named too, so that a device can
 * check its own abbreviation without sending it here.
 */
export async function GET() {
  const store = getPushStore();
  const found = store ? await foundTeachers(store).catch(() => null) : [];
  const blocked = blockedTeachers();
  return NextResponse.json(
    { teachers: teacherChoices(found ?? []).filter((code) => !blocked.includes(code)), blocked },
    // Changes a few times a year (blocking one needs a new deployment, which
    // starts with an empty cache); an answer without the database is not kept.
    { headers: { "Cache-Control": found ? "public, max-age=0, s-maxage=3600" : "no-store" } },
  );
}
