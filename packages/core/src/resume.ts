import { BRAND } from './brand.ts';
import { t } from './strings/index.ts';

/** What the "copy to resume" button copies. It is short on purpose: the agent reads the rest with the CLI. */
export const resumeText = (task: { key: string; title: string; origin?: string }): string =>
  t(task.origin === 'jira' ? 'resume.jira' : 'resume.text', { key: task.key, title: task.title, cmd: BRAND.command });
