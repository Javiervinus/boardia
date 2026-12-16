import { t, type MessageKey, type MessageParams } from './strings/index.ts';

export type ErrorCode = Extract<MessageKey, `error.${string}`> extends `error.${infer C}` ? C : never;

const STATUS: Partial<Record<ErrorCode, number>> = {
  unauthorized: 401,
  forbidden: 403,
  owner_only: 403,
  origin_rejected: 403,
  page_locked: 403,
  launch_owner_only: 403,
  agents_edit_by_parts: 403,
  not_found: 404,
  anchor_missing: 409,
  anchor_ambiguous: 409,
  version_conflict: 409,
  open_subtasks: 409,
  duplicate: 409,
  idempotency_reused: 409,
  parent_archived: 409,
  archived: 409,
  external_project: 409,
  project_has_tasks: 409,
  external_stays: 409,
  external_space: 409,
  external_linked: 409,
  last_space: 409,
  board_not_empty: 409,
  home_closed: 409,
  home_moving: 409,
  home_arriving: 409,
  home_conflict: 409,
  home_stale: 409,
  home_diverged: 409,
  home_chosen: 409,
  home_unreachable: 502,
  home_peer: 401,
  backup_other_home: 409,
  backup_wrong_passphrase: 422,
  restore_no_space: 507,
  jira_off: 409,
  jira_on: 409,
  jira_key: 422,
  jira_down: 502,
  jira_wait: 429,
  jira_writes_off: 409,
  jira_read_only_key: 422,
  jira_moved: 409,
  jira_no_move: 409,
  jira_in_jira: 409,
  jira_unsure: 502,
  jira_app_only: 403,
  too_large: 413,
  range_invalid: 416,
  dialect: 422,
  frame_rejected: 422,
  pairing_failed: 401,
  internal: 500,
};

/** An expected failure. The message is for people; the code and details are for programs. */
export class BoardError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: unknown;

  constructor(code: ErrorCode, params: MessageParams = {}, details?: unknown) {
    super(t(`error.${code}` as MessageKey, params));
    this.name = 'BoardError';
    this.code = code;
    this.status = STATUS[code] ?? 400;
    this.details = details;
  }
}
