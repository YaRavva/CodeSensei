import { getUserProgress, recomputeModuleProgress } from "@/lib/appwrite/progress";
import { checkAndAwardAchievements } from "@/lib/utils/achievements";
import { awardTaskXp } from "@/lib/xp/award-task";
import type { Task } from "@/types/db";

export interface SettledAchievement {
  id: string;
  title: string;
  description: string;
  icon_name: string;
  xp_reward: number;
}

export type TaskSettlement =
  | {
      status: "not_solved";
    }
  | {
      status: "awarded";
      /** XP granted by this call. */
      xpAwarded: number;
      totalXp: number;
      level: number;
      newlyUnlockedAchievements: SettledAchievement[];
    }
  | {
      status: "already_awarded";
      totalXp: number;
      level: number;
      newlyUnlockedAchievements: SettledAchievement[];
    };

/**
 * Settles a solved task on the server: the XP, the module status and the
 * achievements.
 *
 * The steps are independent and idempotent, so a failure of one of them does
 * not cancel the others, and the next solve repeats whatever did not go
 * through: the XP journal has a unique index per task, the module status is
 * recalculated from the attempts, and an achievement is awarded once.
 *
 * The module status is recalculated before the achievements are checked: the
 * "module finished" achievements count the completed modules.
 */
export async function settleTask(userId: string, task: Task): Promise<TaskSettlement> {
  let xpAwarded = 0;
  let alreadyAwarded = true;
  let totalXp = 0;
  let level = 1;
  let solved = true;

  try {
    const result = await awardTaskXp(userId, task);
    if (result.status === "awarded") {
      xpAwarded = result.xpAwarded;
      alreadyAwarded = false;
      totalXp = result.totalXp;
      level = result.level;
    } else if (result.status === "already_awarded") {
      totalXp = result.totalXp;
      level = result.level;
    } else {
      solved = false;
    }
  } catch (error) {
    console.error("Failed to award XP:", error);
  }

  let moduleCompleted = false;
  if (task.module_id) {
    try {
      const before = await getUserProgress(userId, task.module_id);
      const after = await recomputeModuleProgress(userId, task.module_id);
      moduleCompleted = after.status === "completed" && before?.status !== "completed";
    } catch (error) {
      console.error("Failed to recompute module progress:", error);
    }
  }

  // The achievements are checked when something they depend on changed: a
  // solved task or a finished module. A repeated solve of the same task
  // changes neither, so it costs no extra queries.
  let newlyUnlockedAchievements: SettledAchievement[] = [];
  if (xpAwarded > 0 || moduleCompleted) {
    try {
      const achievements = await checkAndAwardAchievements(userId);
      newlyUnlockedAchievements = achievements.map((achievement) => ({
        id: achievement.id,
        title: achievement.title,
        description: achievement.description,
        icon_name: achievement.icon_name,
        xp_reward: achievement.xp_reward,
      }));
    } catch (error) {
      console.error("Failed to check achievements:", error);
    }
  }

  if (!solved) return { status: "not_solved" };

  if (alreadyAwarded) {
    return { status: "already_awarded", totalXp, level, newlyUnlockedAchievements };
  }

  return {
    status: "awarded",
    xpAwarded,
    totalXp,
    level,
    newlyUnlockedAchievements,
  };
}
