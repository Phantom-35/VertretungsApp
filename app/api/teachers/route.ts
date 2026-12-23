import { NextResponse } from "next/server";
import { getPushStore } from "@/lib/push/store";
import { foundTeachers } from "@/lib/push/teacher-codes";
import { teacherChoices } from "@/lib/teachers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The abbreviations to choose from: the fixed list and those found in the plan. */
export async function GET() {
  const store = getPushStore();
  const found = store ? await foundTeachers(store).catch(() => null) : [];
  return NextResponse.json(
    { teachers: teacherChoices(found ?? []) },
    // Changes a few times a year; an answer without the database is not kept.
    { headers: { "Cache-Control": found ? "public, max-age=0, s-maxage=3600" : "no-store" } },
  );
}
