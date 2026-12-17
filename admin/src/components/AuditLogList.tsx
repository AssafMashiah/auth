import { Download, RefreshCw, ScrollText } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api } from '../lib/api';
import { downloadCsv } from '../lib/download';
import { useShell } from '../lib/shell';
import { EVENT_TYPES, humanize, storedTime } from '../lib/ui-logic';
import { errorText } from './feedback';
import { Badge, Card, EmptyState, Loading, Notice } from './ui';

interface AuditLog {
  id: string;
  projectId: string | null;
  eventType: string;
  eventStatus: 'success' | 'failure' | 'warning';
  userId: string | null;
  adminUserId: string | null;
  ipAddress: string | null;
  createdAt: string;
}

const STEP = 50;
const TONE = { success: 'ok', failure: 'danger', warning: 'warn' } as const;

/** The log, newest first. Without a project it covers all of them and names each. */
export function AuditLogList({ projectId, filter }: { projectId?: string; filter?: ReactNode }) {
  const { projects } = useShell();
  const [logs, setLogs] = useState<AuditLog[] | null>(null);
  const [eventType, setEventType] = useState('');
  const [limit, setLimit] = useState(STEP);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      // The API answers with the newest `limit` events and has no pages, so going back asks for more.
      const response = await api.getAuditLogs({ projectId, eventType: eventType || undefined, limit });
      setLogs(response.data ?? []);
      setError('');
    } catch (err) {
      setError(errorText(err, 'The audit log did not load'));
    } finally {
      setLoading(false);
    }
  }, [projectId, eventType, limit]);

  useEffect(() => {
    load();
  }, [load]);

  const projectName = (id: string | null) => projects.find((p) => p.id === id)?.name ?? id ?? '-';

  const save = () =>
    downloadCsv('audit-log', [
      ['Time', 'Project', 'Event', 'Result', 'User', 'Admin', 'IP address'],
      ...logs!.map((log) => [log.createdAt, projectName(log.projectId), log.eventType, log.eventStatus, log.userId ?? '', log.adminUserId ?? '', log.ipAddress ?? '']),
    ]);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {filter}
        <select
          aria-label="Event"
          className="input sm:w-64"
          value={eventType}
          onChange={(e) => {
            setEventType(e.target.value);
            setLimit(STEP);
          }}
        >
          <option value="">All events</option>
          {EVENT_TYPES.map((type) => <option key={type} value={type}>{humanize(type)}</option>)}
        </select>
        <div className="ml-auto flex gap-2">
          <button type="button" className="btn" onClick={load} disabled={loading}>
            <RefreshCw className="h-4 w-4" aria-hidden />
            Refresh
          </button>
          <button type="button" className="btn" onClick={save} disabled={!logs?.length}>
            <Download className="h-4 w-4" aria-hidden />
            CSV
          </button>
        </div>
      </div>

      {error && <Notice className="mb-4">{error}</Notice>}
      {!error && (
        <Card flush>
          {!logs ? (
            <Loading />
          ) : logs.length === 0 ? (
            <EmptyState icon={ScrollText} title="Nothing here" body={eventType ? 'No event of this kind is in the log.' : 'Sign-ins and changes appear here as they happen.'} />
          ) : (
            <table className="table">
              <thead>
                <tr><th>Event</th><th>Result</th>{!projectId && <th>Project</th>}<th>User</th><th>IP address</th><th>Time</th></tr>
              </thead>
              <tbody>
                {logs.map((log) => {
                  const actor = log.userId ?? log.adminUserId;
                  return (
                    <tr key={log.id}>
                      <td className="whitespace-nowrap font-medium">{humanize(log.eventType)}</td>
                      <td><Badge tone={TONE[log.eventStatus] ?? 'neutral'}>{humanize(log.eventStatus)}</Badge></td>
                      {!projectId && <td className="text-muted">{projectName(log.projectId)}</td>}
                      <td className="mono text-muted" title={actor ?? undefined}>
                        {actor ? `${actor.slice(0, 8)}…` : '-'}
                        {!log.userId && log.adminUserId && <span className="font-sans text-xs"> (admin)</span>}
                      </td>
                      <td className="mono text-muted">{log.ipAddress || '-'}</td>
                      <td className="whitespace-nowrap text-muted">{storedTime(log.createdAt).toLocaleString()}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Card>
      )}

      {!error && logs && logs.length >= limit && (
        <div className="mt-4 flex justify-center">
          <button type="button" className="btn" disabled={loading} onClick={() => setLimit(limit + STEP)}>{loading ? 'Loading…' : 'Show more'}</button>
        </div>
      )}
    </>
  );
}
