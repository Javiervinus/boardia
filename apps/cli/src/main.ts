import { ApiError, BoardError, t, UnreachableError, type DialectIssue } from '@task-board/core';
import { CommanderError } from 'commander';
import { createProgram } from './program.ts';
import { DryRun, UsageError } from './session.ts';

/** Exit codes: 1 unexpected, 2 wrong use or rejected data, 3 no server, 4 not found, 5 conflict, 6 not allowed. */
const EXIT: Record<number, number> = { 400: 2, 401: 6, 403: 6, 404: 4, 409: 5, 413: 2, 422: 2 };

const json = process.argv.includes('--json');

function explain(error: ApiError | BoardError): string {
  const details = (error.details ?? {}) as { issues?: DialectIssue[]; current_version?: number };
  const rest = error.code === 'dialect' ? (details.issues ?? []).slice(1).map((issue) => t('error.dialect', { line: issue.line, reason: issue.reason, alternative: issue.alternative })) : [];
  if (error.code === 'version_conflict') rest.push(t('cli.conflict', { version: details.current_version ?? '' }));
  return [error.message, ...rest].join('\n');
}

try {
  await createProgram((text) => console.log(text)).parseAsync();
} catch (error) {
  const cause = error instanceof Error ? error.cause : undefined;
  const fail = (exit: number, code: string, message: string, details?: unknown) => {
    process.exitCode = exit;
    console.error(json ? JSON.stringify({ error: { code, message, details } }, null, 2) : message);
  };
  if (cause instanceof DryRun) {
    const { method, path, body } = cause.request;
    console.log(json ? JSON.stringify({ dry_run: cause.request }, null, 2) : [t('cli.dry', { method, path }), body && JSON.stringify(body, null, 2)].filter(Boolean).join('\n'));
  } else if (error instanceof CommanderError) process.exitCode = error.exitCode ? 2 : 0;
  else if (error instanceof UsageError) fail(2, 'usage', error.message);
  else if (error instanceof UnreachableError) fail(3, 'unreachable', t('cli.error.unreachable', { url: error.message }));
  else if (error instanceof ApiError || error instanceof BoardError) fail(EXIT[error.status] ?? 1, error.code, explain(error), error.details);
  else fail(1, 'internal', error instanceof Error ? error.message : String(error));
}
