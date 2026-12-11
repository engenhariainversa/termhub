import type { Repositories } from '../db/repositories/index.js';

/** A project with fewer of the person's own decisions and current notes than this has little history
 *  (TER-1169): its searches also read the person's other projects, and so do its cards' suggestions
 *  (TER-1318). Measured on 2026-11-12: a project a few weeks old had 4 to 8, the projects worked on for a
 *  month or more well over 15. */
export const THIN_PROJECT_HISTORY = 10;

/** How much of the person's own history a project holds: their decisions (trust `person`) and current notes. */
export async function projectHistory(repos: Pick<Repositories, 'chatDecisions'> & Partial<Pick<Repositories, 'memoryItems'>>, ownerId: string, projectId: string): Promise<number> {
  const [decisions, notes] = await Promise.all([
    repos.chatDecisions.countPersonForProject(ownerId, projectId),
    repos.memoryItems ? repos.memoryItems.countProjectNotes(ownerId, projectId) : Promise.resolve(0),
  ]);
  return decisions + notes;
}

/**
 * Whether a question card in `projectId` may draw on the person's other projects (TER-1318): "Usar o que
 * já decidi em outros projetos" on (TER-1169, on unless they turned it off) and the project has little
 * history (`THIN_PROJECT_HISTORY`). Best effort: a failed read is false, the project alone, as before.
 */
export async function crossProjectRecall(repos: Pick<Repositories, 'users' | 'chatDecisions'> & Partial<Pick<Repositories, 'memoryItems'>>, ownerId: string, projectId: string): Promise<boolean> {
  try {
    if (!(await repos.users.chatCrossProjectMemory(ownerId))) return false;
    return (await projectHistory(repos, ownerId, projectId)) < THIN_PROJECT_HISTORY;
  } catch {
    return false;
  }
}
