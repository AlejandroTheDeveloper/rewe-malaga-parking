import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Database,
  FileJson,
  Filter,
  RefreshCw,
  Server,
  ShieldAlert,
} from 'lucide-react';
import { getFirebaseIdToken } from '../auth/firebase';
import { formatDateTime } from '../utils/format';

export const AUDIT_EVENT_TYPES = [
  'INVITE_CREATED',
  'RESERVATION_CREATED',
  'RESERVATION_BLOCKED_409',
  'MCP_TOOL_CALLED',
  'SPOT_RECLAIMED',
  'TEAMS_ALERT_DISPATCHED',
  'ROLE_SWITCHED',
  'RECLAMATION_NUDGE_SENT',
  'RECLAMATION_KEPT',
] as const;

export interface ReadinessProbeResponse {
  status: string;
  readerHealthy: boolean;
  mode: string;
  extractionMethod?: string | null;
  allowLiveWrites: boolean;
  firestoreEnabled: boolean;
  uptimeSec: number;
  timestamp?: string;
}

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  event: string;
  actor?: string;
  role?: string | null;
  route?: string | null;
  details?: Record<string, unknown>;
}

interface AuditLogsResponse {
  logs: AuditLogEntry[];
  total: number;
  firestoreActive: boolean;
}

async function fetchWithAuth(path: string): Promise<{ ok: boolean; status: number; data: unknown }> {
  const token = await getFirebaseIdToken();
  const res = await fetch(path, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });

  const text = await res.text();
  let data: unknown = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { message: text };
    }
  }
  return { ok: res.ok, status: res.status, data };
}

function formatUptime(uptimeSec: number | undefined): string {
  if (typeof uptimeSec !== 'number' || !Number.isFinite(uptimeSec)) return '—';
  const total = Math.max(0, Math.floor(uptimeSec));
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) return `${hours}h ${mins}m ${secs}s`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

function eventBadgeClass(event: string): string {
  switch (event) {
    case 'SPOT_RECLAIMED':
    case 'RESERVATION_CREATED':
      return 'border-emerald-200 bg-emerald-50 text-emerald-700';
    case 'RESERVATION_BLOCKED_409':
      return 'border-rose-200 bg-rose-50 text-rose-700';
    case 'RECLAMATION_NUDGE_SENT':
    case 'TEAMS_ALERT_DISPATCHED':
      return 'border-amber-200 bg-amber-50 text-amber-800';
    case 'MCP_TOOL_CALLED':
    case 'INVITE_CREATED':
      return 'border-rewe-iceBorder bg-rewe-ice text-rewe-navy';
    case 'RECLAMATION_KEPT':
    case 'ROLE_SWITCHED':
    default:
      return 'border-slate-200 bg-slate-100 text-slate-700';
  }
}

export function AuditOpsTab() {
  const [probe, setProbe] = useState<ReadinessProbeResponse | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [totalLogs, setTotalLogs] = useState(0);
  const [firestoreActive, setFirestoreActive] = useState(false);
  const [eventFilter, setEventFilter] = useState<string>('ALL');
  const [limit, setLimit] = useState<number>(50);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [logsError, setLogsError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setProbeError(null);
    setLogsError(null);

    const params = new URLSearchParams();
    if (eventFilter && eventFilter !== 'ALL') {
      params.set('event', eventFilter);
    }
    params.set('limit', String(limit));

    const [readyResult, auditResult] = await Promise.allSettled([
      fetchWithAuth('/api/ready'),
      fetchWithAuth(`/api/audit-logs?${params.toString()}`),
    ]);

    if (readyResult.status === 'fulfilled') {
      const payload = readyResult.value.data as Partial<ReadinessProbeResponse> & {
        error?: string;
      };
      if (payload && typeof payload.status === 'string') {
        setProbe({
          status: payload.status,
          readerHealthy: Boolean(payload.readerHealthy),
          mode: payload.mode || 'mock',
          extractionMethod: payload.extractionMethod ?? null,
          allowLiveWrites: Boolean(payload.allowLiveWrites),
          firestoreEnabled: Boolean(payload.firestoreEnabled),
          uptimeSec: typeof payload.uptimeSec === 'number' ? payload.uptimeSec : 0,
          timestamp: payload.timestamp,
        });
      } else {
        setProbeError(payload?.error || `Readiness probe returned HTTP ${readyResult.value.status}`);
      }
    } else {
      setProbeError(
        readyResult.reason instanceof Error
          ? readyResult.reason.message
          : 'Failed to reach /api/ready'
      );
    }

    if (auditResult.status === 'fulfilled') {
      const { ok, status, data } = auditResult.value;
      if (ok) {
        const res = data as AuditLogsResponse;
        setLogs(Array.isArray(res.logs) ? res.logs : []);
        setTotalLogs(typeof res.total === 'number' ? res.total : 0);
        setFirestoreActive(Boolean(res.firestoreActive));
      } else {
        const errObj = data as { error?: string; message?: string };
        setLogsError(errObj?.error || errObj?.message || `Audit endpoint returned HTTP ${status}`);
      }
    } else {
      setLogsError(
        auditResult.reason instanceof Error
          ? auditResult.reason.message
          : 'Failed to load audit logs'
      );
    }

    setLoading(false);
  }, [eventFilter, limit]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const isReady = probe?.status === 'ready' || probe?.status === 'ok';

  return (
    <div className="space-y-6">
      {/* Live Readiness Probe Card */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-col justify-between gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-center">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-rewe-navy text-rewe-lime">
              <Activity className="h-4.5 w-4.5" />
            </span>
            <div>
              <h2 className="text-base font-bold text-rewe-midnight">
                Live Readiness &amp; Runtime Probe
              </h2>
              <p className="text-xs text-slate-500">
                Real-time telemetry from <code className="font-mono">GET /api/ready</code> (EU Cloud
                Run health &amp; Agentic Reader bridge)
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void loadData()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 self-start rounded-xl bg-rewe-navy px-3.5 py-2 text-xs font-bold text-rewe-lime shadow-sm transition hover:bg-rewe-navyLight disabled:opacity-50 sm:self-auto"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh Probe &amp; Logs
          </button>
        </div>

        {probeError ? (
          <div className="mt-4 flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-700">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            {probeError}
          </div>
        ) : !probe ? (
          <div className="mt-4 rounded-xl border border-dashed border-slate-200 bg-rewe-surface px-4 py-5 text-center text-xs text-slate-500">
            Probing service readiness…
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-7">
            <div className="rounded-xl border border-slate-200 bg-rewe-surface/70 p-3">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Status
              </div>
              <div className="mt-1 flex items-center gap-1.5">
                {isReady ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                ) : (
                  <ShieldAlert className="h-4 w-4 text-amber-600" />
                )}
                <span
                  className={`text-sm font-bold ${
                    isReady ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  {probe.status}
                </span>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-rewe-surface/70 p-3">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Reader Healthy
              </div>
              <div className="mt-1 text-sm font-bold text-rewe-midnight">
                {probe.readerHealthy ? (
                  <span className="text-emerald-700">Healthy</span>
                ) : (
                  <span className="text-rose-700">Unreachable</span>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-rewe-surface/70 p-3">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Mode
              </div>
              <div className="mt-1 font-mono text-sm font-bold text-rewe-navy">{probe.mode}</div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-rewe-surface/70 p-3">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Extraction
              </div>
              <div className="mt-1 truncate font-mono text-xs font-semibold text-rewe-midnight">
                {probe.extractionMethod || 'n/a'}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-rewe-surface/70 p-3">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Live Writes
              </div>
              <div className="mt-1 text-sm font-bold">
                {probe.allowLiveWrites ? (
                  <span className="text-amber-700">Enabled</span>
                ) : (
                  <span className="text-slate-700">Read-Only Safe</span>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-rewe-surface/70 p-3">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Firestore
              </div>
              <div className="mt-1 flex items-center gap-1 text-sm font-bold text-rewe-midnight">
                <Database className="h-3.5 w-3.5 text-rewe-navy" />
                {probe.firestoreEnabled ? 'Enabled' : 'Fallback'}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-rewe-surface/70 p-3">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Uptime
              </div>
              <div className="mt-1 flex items-center gap-1 font-mono text-sm font-bold tabular-nums text-rewe-midnight">
                <Server className="h-3.5 w-3.5 text-rewe-navy" />
                {formatUptime(probe.uptimeSec)}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Filterable Structured Audit Timeline */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-col justify-between gap-4 border-b border-slate-100 pb-4 lg:flex-row lg:items-center">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-rewe-midnight">
                Structured Security &amp; Operations Audit Log
              </h2>
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                  firestoreActive
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-rewe-iceBorder bg-rewe-ice text-rewe-navy'
                }`}
              >
                <Database className="h-3 w-3" />
                {firestoreActive ? 'Cloud Firestore (parking_audit_logs)' : 'In-Memory Ring Buffer'}
              </span>
              <span className="rounded-full bg-rewe-surface px-2.5 py-0.5 font-mono text-[11px] font-semibold text-slate-600">
                {totalLogs} matching
              </span>
            </div>
            <p className="text-xs text-slate-500">
              Immutable structured JSON audit trail (<code className="font-mono">GET /api/audit-logs</code>)
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-rewe-surface px-3 py-1.5 text-xs font-semibold text-rewe-midnight">
              <Filter className="h-3.5 w-3.5 text-slate-500" />
              <select
                value={eventFilter}
                onChange={(e) => setEventFilter(e.target.value)}
                aria-label="Filter audit events"
                className="bg-transparent text-xs font-semibold text-rewe-midnight focus:outline-none"
              >
                <option value="ALL">All Events</option>
                {AUDIT_EVENT_TYPES.map((ev) => (
                  <option key={ev} value={ev}>
                    {ev}
                  </option>
                ))}
              </select>
            </label>

            <select
              value={limit}
              onChange={(e) => setLimit(Number(e.target.value))}
              aria-label="Audit log limit"
              className="rounded-xl border border-slate-200 bg-rewe-surface px-3 py-1.5 text-xs font-semibold text-rewe-midnight focus:outline-none"
            >
              <option value={25}>Last 25</option>
              <option value={50}>Last 50</option>
              <option value={100}>Last 100</option>
              <option value={200}>Last 200</option>
            </select>

            <button
              type="button"
              onClick={() => void loadData()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-rewe-navy transition hover:bg-rewe-surface disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        {logsError ? (
          <div className="mt-4 flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-700">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            {logsError}
          </div>
        ) : logs.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-slate-200 bg-rewe-surface px-4 py-8 text-center text-xs text-slate-500">
            {loading ? 'Loading structured audit logs…' : 'No audit events recorded for this filter yet.'}
          </div>
        ) : (
          <div className="mt-4 divide-y divide-slate-100 rounded-xl border border-slate-200">
            {logs.map((entry) => {
              const isExpanded = Boolean(expandedIds[entry.id]);
              return (
                <div key={entry.id} className="p-3.5 transition hover:bg-rewe-surface/50">
                  <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-bold ${eventBadgeClass(
                          entry.event
                        )}`}
                      >
                        {entry.event}
                      </span>
                      <span className="text-xs font-semibold text-rewe-midnight">
                        {entry.actor || 'system'}
                      </span>
                      {entry.role && (
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-slate-600">
                          {entry.role}
                        </span>
                      )}
                      {entry.route && (
                        <span className="font-mono text-[11px] text-slate-500">{entry.route}</span>
                      )}
                    </div>

                    <div className="flex items-center gap-3">
                      <span className="font-mono text-[11px] tabular-nums text-slate-500">
                        {formatDateTime(entry.timestamp)}
                      </span>
                      <button
                        type="button"
                        onClick={() => toggleExpand(entry.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-rewe-navy hover:bg-rewe-ice/40"
                      >
                        <FileJson className="h-3 w-3" />
                        JSON
                        {isExpanded ? (
                          <ChevronDown className="h-3 w-3" />
                        ) : (
                          <ChevronRight className="h-3 w-3" />
                        )}
                      </button>
                    </div>
                  </div>

                  {!isExpanded && entry.details && Object.keys(entry.details).length > 0 && (
                    <pre className="mt-2 truncate rounded-lg bg-rewe-surface px-2.5 py-1 font-mono text-[11px] text-slate-600">
                      {JSON.stringify(entry.details)}
                    </pre>
                  )}

                  {isExpanded && (
                    <pre className="mt-2 overflow-x-auto rounded-xl bg-rewe-midnight p-3 font-mono text-[11px] leading-relaxed text-rewe-ice">
                      {JSON.stringify(entry, null, 2)}
                    </pre>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
