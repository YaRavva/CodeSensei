import { TABLES } from "@/lib/appwrite/config";
import { listRowsByValues, Query } from "@/lib/appwrite/db";
import { listPublishedModules } from "@/lib/appwrite/modules";
import { listUserProgress } from "@/lib/appwrite/progress";
import { isModuleOpen, isStaffRole } from "@/lib/course-access";
import { buildCourseIndex, type CourseIndex, type IndexableTask } from "@/lib/search/course-index";
import type { Module } from "@/types/db";

/**
 * Сборка индекса поиска для конкретного ученика.
 *
 * Ученик видит только опубликованные модули и только те, чей уровень уже
 * открыт (PRD 3.2): теория и задания закрытых уровней в выдаче не появляются.
 * Учитель и администратор видят всё.
 */

async function listTasksOfModules(moduleIds: string[]): Promise<IndexableTask[]> {
  if (moduleIds.length === 0) return [];

  const rows = await listRowsByValues(TABLES.tasks, "module_id", moduleIds, [
    Query.select(["module_id", "title", "description", "order_index"]),
  ]);

  return rows.map((row) => ({
    id: row.$id,
    module_id: row.module_id as string,
    title: row.title as string,
    description: row.description as string,
    order_index: Number(row.order_index ?? 0),
  }));
}

/** Модули, доступные ученику: опубликованные и открытые по уровню. */
async function listAccessibleModules(
  userId: string,
  role: string | null | undefined
): Promise<Module[]> {
  const published = await listPublishedModules();
  if (isStaffRole(role)) return published;

  const progress = await listUserProgress(userId);
  return published.filter((module) => isModuleOpen(module.id, progress));
}

/** Индекс поиска по теории и заданиям, доступным ученику. */
export async function buildIndexForUser(
  userId: string,
  role: string | null | undefined
): Promise<CourseIndex> {
  const modules = await listAccessibleModules(userId, role);
  if (modules.length === 0) {
    return { documents: [], sectionsByModule: new Map() };
  }

  const tasks = await listTasksOfModules(modules.map((module) => module.id));

  return buildCourseIndex(modules, tasks);
}
