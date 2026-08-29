/**
 * Skill Navigator — handles skill switching/navigation.
 * TypeScript rewrite with proper type annotations.
 */

export const IPC_SKILL_UPDATED = "skill-updated";

// List of available skills
export const AVAILABLE_SKILLS: readonly string[] = ["dsa"];

interface SkillState {
  activeSkill: string;
}

interface SessionManager {
  setActiveSkill(skill: string): void;
}

interface WindowManager {
  broadcastToAllWindows(channel: string, data: unknown): void;
}

/**
 * Navigate to the next or previous skill.
 */
export function navigateSkill(
  direction: number,
  state: SkillState,
  sessionManager: SessionManager,
  windowManager: WindowManager,
): string | null {
  const currentIndex = AVAILABLE_SKILLS.indexOf(state.activeSkill);
  if (currentIndex === -1) return null;

  let newIndex = currentIndex + direction;
  if (newIndex >= AVAILABLE_SKILLS.length) {
    newIndex = 0;
  } else if (newIndex < 0) {
    newIndex = AVAILABLE_SKILLS.length - 1;
  }

  const newSkill = AVAILABLE_SKILLS[newIndex];
  state.activeSkill = newSkill;

  sessionManager.setActiveSkill(newSkill);
  windowManager.broadcastToAllWindows(IPC_SKILL_UPDATED, { skill: newSkill });

  return newSkill;
}

/**
 * Set the active skill directly.
 */
export function setActiveSkill(
  skill: string,
  state: SkillState,
  sessionManager: SessionManager,
  windowManager: WindowManager,
): void {
  state.activeSkill = skill;
  sessionManager.setActiveSkill(skill);
  windowManager.broadcastToAllWindows(IPC_SKILL_UPDATED, { skill });
}
