/**
 * Repairs progress and XP data that diverged from the attempts log.
 *
 * Two problems are fixed:
 *
 *  1. A module whose tasks are all solved but whose `user_progress` row still
 *     says "in progress". The status was recalculated only inside the XP award
 *     request, so a lost request left the module open forever and the next
 *     course level locked (PRD 3.2).
 *  2. XP for a solved task or an earned achievement that was never written to
 *     the journal (`xp_events`). `users.total_xp` must match the sum of the
 *     journal (PRD 9.1).
 *
 * The full audit of the achievements stays in reconcile-data.ts: it also
 * revokes the achievements that are not earned any more.
 *
 * Dry run by default. Take a backup first (backup.ts).
 * Run: bun --env-file=.env.local --import tsx scripts/maintenance/repair-module-progress.ts [--apply] [--user <id>]
 */
import { writeFileSync } from "node:fs";
import { TABLES } from "@/lib/appwrite/config";
import { createRow, updateRow } from "@/lib/appwrite/db";
import { recomputeModuleProgress } from "@/lib/appwrite/progress";
import { CURRICULUM } from "@/lib/curriculum";
import { calculateLevel } from "@/lib/utils/levels";
import { calculateXP } from "@/lib/utils/xp-calculation";
import { XP_JOURNAL_START } from "@/lib/xp/award-task";
import type { TaskAttempt } from "@/types/db";
import { adminTables, listAll } from "./backup";

type Row = Record<string, unknown>;

const APPLY = process.argv.includes("--apply");
const USER_ARG = process.argv.indexOf("--user");
const ONLY_USER = USER_ARG > -1 ? process.argv[USER_ARG + 1] : null;

function toAttempt(row: Row): TaskAttempt {
  return { ...row, id: row.$id } as unknown as TaskAttempt;
}

/** XP of a task by the server rules, from the attempts of the user. */
function taskXp(
  task: Row,
  taskAttempts: TaskAttempt[],
  averageExecutionTime: number | undefined
): { amount: number; attemptNumber: number; usedAiHint: boolean; first: TaskAttempt } {
  const index = taskAttempts.findIndex((a) => a.is_successful);
  const first = taskAttempts[index];
  const usedAiHint = taskAttempts.slice(0, index + 1).some((a) => a.used_ai_hint);
  const calculation = calculateXP({
    baseXP: Number(task.xp_reward ?? 0),
    difficulty: (task.difficulty as "easy" | "medium" | "hard") ?? "easy",
    attemptNumber: index + 1,
    usedAiHint,
    isFirstAttempt: index === 0,
    executionTime: first.execution_time_ms ?? undefined,
    averageExecutionTime,
  });
  return { amount: calculation.totalXP, attemptNumber: index + 1, usedAiHint, first };
}

async function main() {
  const db = adminTables();
  const [users, tasks, attemptsRaw, progress, achievements, awards, events] = await Promise.all(
    [
      "users",
      "tasks",
      "task_attempts",
      "user_progress",
      "achievements",
      "user_achievements",
      "xp_events",
    ].map((table) => listAll(db, table))
  );

  const taskById = new Map(tasks.map((task) => [task.$id as string, task]));

  const tasksByModule = new Map<string, string[]>();
  for (const task of tasks) {
    const moduleId = task.module_id as string;
    const list = tasksByModule.get(moduleId) ?? [];
    list.push(task.$id as string);
    tasksByModule.set(moduleId, list);
  }

  const attemptsByUser = new Map<string, TaskAttempt[]>();
  for (const row of attemptsRaw) {
    const userId = row.user_id as string;
    const list = attemptsByUser.get(userId) ?? [];
    list.push(toAttempt(row));
    attemptsByUser.set(userId, list);
  }
  for (const list of attemptsByUser.values()) {
    list.sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  const progressByUserModule = new Map<string, Row>();
  for (const row of progress) {
    progressByUserModule.set(`${row.user_id}|${row.module_id}`, row);
  }

  const eventKeys = new Set(events.map((e) => `${e.user_id}|${e.source_type}|${e.source_id}`));

  // Average execution time of the successful attempts per task (the "faster" bonus).
  const timesByTask = new Map<string, number[]>();
  for (const attempt of attemptsRaw) {
    if (!attempt.is_successful || !(Number(attempt.execution_time_ms) > 0)) continue;
    const list = timesByTask.get(attempt.task_id as string) ?? [];
    list.push(Number(attempt.execution_time_ms));
    timesByTask.set(attempt.task_id as string, list);
  }
  const average = (list?: number[]) =>
    list?.length ? list.reduce((sum, value) => sum + value, 0) / list.length : undefined;

  const achievementById = new Map(achievements.map((a) => [a.$id as string, a]));

  const plan = {
    progressFixes: [] as {
      userId: string;
      moduleId: string;
      from: string;
      to: string;
      completedAt: string | null;
    }[],
    missingAwards: [] as {
      userId: string;
      sourceType: "task" | "achievement";
      sourceId: string;
      amount: number;
      createdAt: string;
      details: string;
    }[],
    xpFixes: [] as { userId: string; from: number; to: number; level: number }[],
  };

  for (const user of users) {
    const userId = user.$id as string;
    if (ONLY_USER && userId !== ONLY_USER) continue;

    const attempts = attemptsByUser.get(userId) ?? [];

    // --- 1. Module status versus the attempts log ---
    const solvedByModule = new Map<string, Set<string>>();
    const lastSuccessAt = new Map<string, string>();
    for (const attempt of attempts) {
      if (!attempt.is_successful) continue;
      const moduleId = taskById.get(attempt.task_id)?.module_id as string | undefined;
      if (!moduleId) continue;
      const solved = solvedByModule.get(moduleId) ?? new Set<string>();
      solved.add(attempt.task_id);
      solvedByModule.set(moduleId, solved);
      const at = attempt.created_at;
      if (!lastSuccessAt.has(moduleId) || at > (lastSuccessAt.get(moduleId) as string)) {
        lastSuccessAt.set(moduleId, at);
      }
    }

    for (const module of CURRICULUM) {
      const moduleTaskIds = tasksByModule.get(module.id) ?? [];
      if (moduleTaskIds.length === 0) continue;
      const solved = solvedByModule.get(module.id);
      if (!solved) continue;

      const row = progressByUserModule.get(`${userId}|${module.id}`);
      const current = (row?.status as string) ?? "not_started";
      const shouldBe = moduleTaskIds.every((id) => solved.has(id)) ? "completed" : "in_progress";
      if (current === shouldBe) continue;

      const trueCompletion = lastSuccessAt.get(module.id) ?? null;
      // The completion moment is written once: a status that was fixed late
      // must not carry the moment of the fix.
      const stored = row?.first_completed_at as string | null;
      const completedAt =
        shouldBe === "completed" && stored && trueCompletion && stored > trueCompletion
          ? trueCompletion
          : stored;

      plan.progressFixes.push({
        userId,
        moduleId: module.id,
        from: current,
        to: shouldBe,
        completedAt,
      });
    }

    // --- 2. XP awards missing from the journal ---
    // Only the first successful attempt of a task counts: XP is granted once
    // per task.
    const awardedTasks = new Set<string>();
    for (const attempt of attempts) {
      if (!attempt.is_successful) continue;
      const task = taskById.get(attempt.task_id);
      if (!task) continue;
      if (awardedTasks.has(attempt.task_id as string)) continue;
      if (eventKeys.has(`${userId}|task|${attempt.task_id}`)) continue;

      const taskAttempts = attempts.filter((a) => a.task_id === attempt.task_id);
      const xp = taskXp(task, taskAttempts, average(timesByTask.get(attempt.task_id as string)));
      awardedTasks.add(attempt.task_id as string);
      plan.missingAwards.push({
        userId,
        sourceType: "task",
        sourceId: attempt.task_id as string,
        amount: xp.amount,
        createdAt: attempt.created_at < XP_JOURNAL_START ? attempt.created_at : xp.first.created_at,
        details: JSON.stringify({
          attemptId: xp.first.id,
          attemptNumber: xp.attemptNumber,
          usedAiHint: xp.usedAiHint,
          repaired: true,
        }),
      });
    }

    for (const award of awards.filter((a) => a.user_id === userId)) {
      const achievement = achievementById.get(award.achievement_id as string);
      if (!achievement) continue;
      if (Number(achievement.xp_reward ?? 0) <= 0) continue;
      if (eventKeys.has(`${userId}|achievement|${award.achievement_id}`)) continue;
      plan.missingAwards.push({
        userId,
        sourceType: "achievement",
        sourceId: award.achievement_id as string,
        amount: Number(achievement.xp_reward ?? 0),
        createdAt: award.earned_at as string,
        details: JSON.stringify({ repaired: true }),
      });
    }

    // --- 3. XP total versus the journal ---
    const journalSum = events
      .filter((e) => e.user_id === userId)
      .reduce((sum, e) => sum + Number(e.amount ?? 0), 0);
    const missing = plan.missingAwards
      .filter((a) => a.userId === userId)
      .reduce((sum, a) => sum + a.amount, 0);
    const expected = journalSum + missing;
    const current = Number(user.total_xp ?? 0);
    if (expected !== current) {
      plan.xpFixes.push({
        userId,
        from: current,
        to: expected,
        level: calculateLevel(expected),
      });
    }
  }

  console.log(
    JSON.stringify(
      {
        mode: APPLY ? "apply" : "dry-run",
        user: ONLY_USER ?? "all",
        progressFixes: plan.progressFixes.length,
        missingAwards: plan.missingAwards.length,
        missingXp: plan.missingAwards.reduce((sum, a) => sum + a.amount, 0),
        xpFixes: plan.xpFixes.length,
      },
      null,
      1
    )
  );
  for (const fix of plan.progressFixes) {
    console.log(`  progress ${fix.userId} ${fix.moduleId}: ${fix.from} -> ${fix.to}`);
  }
  for (const award of plan.missingAwards) {
    console.log(
      `  award ${award.userId} ${award.sourceType}:${award.sourceId} +${award.amount} XP`
    );
  }
  for (const fix of plan.xpFixes) {
    console.log(`  xp ${fix.userId}: ${fix.from} -> ${fix.to} (level ${fix.level})`);
  }

  writeFileSync("repair-module-progress-report.json", JSON.stringify(plan, null, 1));
  if (!APPLY) return;

  for (const award of plan.missingAwards) {
    await createRow(TABLES.xpEvents, {
      user_id: award.userId,
      source_type: award.sourceType,
      source_id: award.sourceId,
      amount: award.amount,
      details: award.details,
      created_at: award.createdAt,
    }).catch((error: unknown) => {
      const code =
        typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
      if (code !== 409) throw error;
    });
  }

  for (const fix of plan.xpFixes) {
    await updateRow(TABLES.users, fix.userId, {
      total_xp: fix.to,
      current_level: fix.level,
    });
  }

  // The status is written through the production function, so the repair uses
  // exactly the same rules as a live solve.
  for (const fix of plan.progressFixes) {
    await recomputeModuleProgress(fix.userId, fix.moduleId);
    if (fix.to === "completed" && fix.completedAt) {
      const row = progressByUserModule.get(`${fix.userId}|${fix.moduleId}`);
      if (row) {
        await updateRow(TABLES.userProgress, row.$id as string, {
          first_completed_at: fix.completedAt,
        });
      }
    }
  }

  console.log("\napplied");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
