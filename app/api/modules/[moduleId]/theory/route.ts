import { NextResponse } from "next/server";
import { badRequest } from "@/lib/appwrite/api";
import { getPublishedModule } from "@/lib/appwrite/modules";
import { listUserProgress, markTheoryRead } from "@/lib/appwrite/progress";
import { isModuleOpen, isStaffRole } from "@/lib/course-access";
import { getAuthContext } from "@/lib/utils/auth";

interface RouteContext {
  params: Promise<{ moduleId: string }>;
}

/**
 * Records that the student has read the module theory.
 *
 * The moment is written server-side: the module opens on the first unsolved
 * task only after the theory has been read, and the fact survives reopening
 * the page on another device.
 */
export async function POST(_request: Request, { params }: RouteContext) {
  const context = await getAuthContext();
  if (!context) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { moduleId } = await params;
  if (!moduleId) return badRequest("Не указан модуль");

  const module = await getPublishedModule(moduleId);
  if (!module) {
    return NextResponse.json({ error: "Модуль не найден" }, { status: 404 });
  }

  if (
    !isStaffRole(context.profile.role) &&
    !isModuleOpen(moduleId, await listUserProgress(context.user.$id))
  ) {
    return NextResponse.json({ error: "Модуль недоступен" }, { status: 403 });
  }

  const progress = await markTheoryRead(context.user.$id, moduleId);

  return NextResponse.json({ theoryReadAt: progress.theory_read_at });
}
