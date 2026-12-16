import type { JiraItem, JiraState, Status, Task } from '@task-board/core';

/** No task of the board has an id like this, and the server does not know it. */
const idOf = (key: string) => `jira-${key}`;
const JIRA = { id: 'jira', kind: 'integration', name: 'Jira' } as const;

/**
 * What Jira says, with every field the screens read. An older server, or a picture an older app kept, sends items
 * without the fields that came later: they get what the screens can draw, and never break them.
 */
export function jiraShape(raw: JiraState | null | undefined): JiraState | null {
  if (!raw || typeof raw !== 'object') return null;
  const items = Array.isArray(raw.items) ? raw.items : [];
  return {
    ...raw,
    sprints: Array.isArray(raw.sprints) ? raw.sprints : [],
    writes: raw.writes === true,
    error: raw.error ?? null,
    items: items.map((item: Partial<JiraItem> & Pick<JiraItem, 'key'>): JiraItem => ({
      ...item,
      title: item.title ?? item.key,
      url: item.url ?? '',
      status: item.status ?? '',
      category: item.category ?? 'todo',
      due_date: item.due_date ?? null,
      updated_at: item.updated_at ?? new Date(0).toISOString(),
      parent_key: item.parent_key ?? null,
      sprint: item.sprint ?? null,
      status_id: item.status_id ?? '',
      column: item.column ?? null,
      type: item.type?.kind ? item.type : { kind: item.parent_key ? 'sub' : 'task', name: item.type?.name ?? '' },
      assignee: item.assignee ?? null,
      // Before it said whose it was, the server sent only his.
      mine: item.mine ?? true,
      since: item.since ?? item.updated_at ?? new Date(0).toISOString(),
      code: item.code ?? null,
    })),
  };
}

/** What is assigned in Jira, as tasks that can only be read. What is due goes first. */
export function jiraTasks(state: JiraState | null, statuses: Status[]): Task[] {
  if (!state) return [];
  const items = new Map(state.items.map((item) => [item.key, item]));
  // Together only when the parent is also his and in the same part of the page.
  const parentOf = (item: JiraItem) => {
    const up = items.get(item.parent_key ?? '');
    return up?.sprint === item.sprint ? up : undefined;
  };
  const due = (item: JiraItem) => item.due_date ?? '9';
  return [...state.items]
    .sort((a, b) => (due(a) < due(b) ? -1 : due(a) > due(b) ? 1 : 0))
    .flatMap((item, i): Task[] => {
      const status = statuses.find((x) => x.category === item.category);
      if (!status) return [];
      const up = parentOf(item);
      const position = String(i).padStart(5, '0');
      return [
        {
          id: idOf(item.key),
          key: item.key,
          former_keys: [],
          title: item.title,
          project_id: state.project_id,
          project_key: '',
          parent: up ? { id: idOf(up.key), key: up.key, title: up.title, category: up.category } : null,
          external_parent_key: item.parent_key,
          status_id: status.id,
          status: item.status || status.name,
          category: item.category,
          position,
          sub_position: position,
          due_date: item.due_date,
          for_launch: false,
          assignee: null,
          labels: [],
          note: null,
          block: null,
          unblocked: null,
          subtasks: { total: 0, done: 0, canceled: 0 },
          comments: 0,
          attachments: 0,
          document_id: '',
          has_description: false,
          evidence: null,
          origin: 'jira',
          external_url: item.url,
          started_at: null,
          closed_at: null,
          closed_by: null,
          created_by: JIRA,
          created_at: item.updated_at,
          updated_at: item.updated_at,
          archived_at: null,
          version: 1,
        },
      ];
    });
}
