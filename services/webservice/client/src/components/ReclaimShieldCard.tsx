import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Unlock,
} from 'lucide-react';
import { getFirebaseIdToken } from '../auth/firebase';
import type { ParkingStatus } from '../types/parking';

export type ReclamationCandidateStatus =
  | 'EXPIRING_SOON'
  | 'MONITORED'
  | 'FIXED_PASS_IDLE'
  | 'KEPT';

export interface PendingNudgeInfo {
  token: string;
  sentAt: string;
  respondUrl?: string;
  deliveryStatus?: string;
}

export interface ReclamationCandidate {
  candidateId: string;
  id: string;
  kind: 'reservation' | 'pass';
  label: string;
  ownerName: string;
  slotCode: string;
  plates: string[];
  startTime: string | null;
  elapsedMinutes: number | null;
  minutesToEquinsaExpiry: number | null;
  equinsaIdEstresTarget: number | null;
  status: ReclamationCandidateStatus;
  reason: string;
  pendingNudge: PendingNudgeInfo | null;
}

export interface ReclamationMetrics {
  reclaimedCount: number;
  keptCount: number;
  nudgedCount: number;
  activeCandidatesCount: number;
  estimatedCapacityLiftPct: number;
}

interface CandidatesResponse {
  candidates: ReclamationCandidate[];
  metrics: ReclamationMetrics;
  guardrail?: string;
}

interface NudgeResponse {
  nudge: {
    token: string;
    candidateId: string;
    slotCode: string;
    respondUrl: string;
    deliveryStatus?: string;
    sentAt?: string;
  };
  metrics: ReclamationMetrics;
}

interface SweepResponse {
  nudged: Array<{
    token: string;
    candidateId: string;
    slotCode: string;
    respondUrl: string;
    deliveryStatus?: string;
    sentAt?: string;
  }>;
  metrics: ReclamationMetrics;
}

interface RespondResponse {
  ok: boolean;
  action: 'release' | 'keep';
  candidateId: string;
  slotCode: string;
  status?: ParkingStatus | null;
  metrics: ReclamationMetrics;
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const token = await getFirebaseIdToken();
  const res = await fetch(path, {
    credentials: 'include',
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init?.headers ?? {}),
    },
  });

  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = { message: text };
    }
  }

  if (!res.ok) {
    const msg =
      (typeof parsed.error === 'string' && parsed.error) ||
      (typeof parsed.message === 'string' && parsed.message) ||
      `Request failed (${res.status})`;
    throw new Error(msg);
  }

  return parsed as T;
}

function candidateBadgeClass(status: ReclamationCandidateStatus): string {
  switch (status) {
    case 'EXPIRING_SOON':
      return 'border-rose-200 bg-rose-50 text-rose-700';
    case 'FIXED_PASS_IDLE':
      return 'border-amber-200 bg-amber-50 text-amber-800';
    case 'KEPT':
      return 'border-emerald-200 bg-emerald-50 text-emerald-700';
    case 'MONITORED':
    default:
      return 'border-rewe-iceBorder bg-rewe-ice text-rewe-navy';
  }
}

function candidateStatusLabel(status: ReclamationCandidateStatus): string {
  switch (status) {
    case 'EXPIRING_SOON':
      return 'Expiring Soon (>=90m)';
    case 'FIXED_PASS_IDLE':
      return 'Fixed Pass Idle';
    case 'KEPT':
      return 'Owner Kept';
    case 'MONITORED':
    default:
      return 'Monitored (<90m)';
  }
}

export function ReclaimShieldCard({
  onStatusUpdated,
}: {
  onStatusUpdated?: (status: ParkingStatus) => void;
}) {
  const [candidates, setCandidates] = useState<ReclamationCandidate[]>([]);
  const [metrics, setMetrics] = useState<ReclamationMetrics>({
    reclaimedCount: 0,
    keptCount: 0,
    nudgedCount: 0,
    activeCandidatesCount: 0,
    estimatedCapacityLiftPct: 0,
  });
  const [nudgeTokens, setNudgeTokens] = useState<Record<string, PendingNudgeInfo>>({});
  const [loading, setLoading] = useState(true);
  const [sweeping, setSweeping] = useState(false);
  const [busyCandidateId, setBusyCandidateId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(
    null
  );

  const loadCandidates = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiFetch<CandidatesResponse>('/api/reclamation/candidates');
      setCandidates(data.candidates ?? []);
      if (data.metrics) {
        setMetrics(data.metrics);
      }
      const nextTokens: Record<string, PendingNudgeInfo> = {};
      for (const c of data.candidates ?? []) {
        if (c.pendingNudge?.token) {
          nextTokens[c.candidateId] = c.pendingNudge;
        }
      }
      setNudgeTokens((prev) => ({ ...prev, ...nextTokens }));
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to load 120m Shield candidates.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCandidates();
  }, [loadCandidates]);

  const handleSendNudge = async (candidate: ReclamationCandidate) => {
    setBusyCandidateId(candidate.candidateId);
    setFeedback(null);
    try {
      const res = await apiFetch<NudgeResponse>('/api/reclamation/nudge', {
        method: 'POST',
        body: JSON.stringify({
          candidateId: candidate.candidateId,
          kind: candidate.kind,
          label: candidate.label,
          ownerName: candidate.ownerName,
          slotCode: candidate.slotCode,
        }),
      });
      setNudgeTokens((prev) => ({
        ...prev,
        [candidate.candidateId]: {
          token: res.nudge.token,
          sentAt: res.nudge.sentAt || new Date().toISOString(),
          respondUrl: res.nudge.respondUrl,
          deliveryStatus: res.nudge.deliveryStatus,
        },
      }));
      if (res.metrics) setMetrics(res.metrics);
      setFeedback({
        kind: 'success',
        text: `Consent nudge sent to ${candidate.ownerName} for slot ${candidate.slotCode} (${res.nudge.deliveryStatus || 'ready'}).`,
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to send consent nudge.',
      });
    } finally {
      setBusyCandidateId(null);
    }
  };

  const handleSweepIdle = async () => {
    setSweeping(true);
    setFeedback(null);
    try {
      const res = await apiFetch<SweepResponse>('/api/reclamation/sweep', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (res.nudged.length > 0) {
        setNudgeTokens((prev) => {
          const updated = { ...prev };
          for (const item of res.nudged) {
            updated[item.candidateId] = {
              token: item.token,
              sentAt: item.sentAt || new Date().toISOString(),
              respondUrl: item.respondUrl,
              deliveryStatus: item.deliveryStatus,
            };
          }
          return updated;
        });
      }
      if (res.metrics) setMetrics(res.metrics);
      setFeedback({
        kind: 'success',
        text:
          res.nudged.length > 0
            ? `Dispatched ${res.nudged.length} consent nudge(s) to idle/expiring owners (0 unilateral revocations).`
            : 'All eligible idle or expiring slots already have pending consent nudges.',
      });
      await loadCandidates();
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Sweep failed.',
      });
    } finally {
      setSweeping(false);
    }
  };

  const handleConsentResponse = async (
    candidate: ReclamationCandidate,
    token: string,
    action: 'release' | 'keep'
  ) => {
    setBusyCandidateId(candidate.candidateId);
    setFeedback(null);
    try {
      const res = await apiFetch<RespondResponse>(
        `/api/reclamation/respond/${encodeURIComponent(token)}`,
        {
          method: 'POST',
          body: JSON.stringify({ action }),
        }
      );

      setNudgeTokens((prev) => {
        const next = { ...prev };
        delete next[candidate.candidateId];
        return next;
      });

      if (res.metrics) setMetrics(res.metrics);
      if (action === 'release' && res.status) {
        onStatusUpdated?.(res.status);
      }

      setFeedback({
        kind: 'success',
        text:
          action === 'release'
            ? `Owner released spot ${candidate.slotCode} — capacity reopened and audited.`
            : `Owner confirmed keeping spot ${candidate.slotCode} — protected from sweeps.`,
      });
      await loadCandidates();
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to process consent response.',
      });
    } finally {
      setBusyCandidateId(null);
    }
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-col justify-between gap-4 border-b border-slate-100 pb-4 sm:flex-row sm:items-start">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-rewe-navy text-rewe-lime">
              <ShieldCheck className="h-4 w-4" />
            </span>
            <div>
              <h3 className="text-base font-bold text-rewe-midnight">
                No-Show Auto-Release &amp; Equinsa 120m Shield
              </h3>
              <p className="text-xs text-slate-500">
                Detects unused reservations approaching Equinsa 120m auto-expiry (id_estres=4) &amp;
                idle fixed passes after 10:00 CET.
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadCandidates()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-rewe-surface px-3 py-2 text-xs font-semibold text-rewe-midnight transition hover:bg-slate-100 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => void handleSweepIdle()}
            disabled={sweeping || loading}
            className="inline-flex items-center gap-1.5 rounded-xl bg-rewe-navy px-3.5 py-2 text-xs font-bold text-rewe-lime shadow-sm transition hover:bg-rewe-navyLight disabled:opacity-50"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {sweeping ? 'Sweeping…' : 'Sweep & Nudge Idle'}
          </button>
        </div>
      </div>

      {/* ROI Pills */}
      <div className="mt-4 flex flex-wrap items-center gap-2.5">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800">
          <Unlock className="h-3.5 w-3.5" />
          Slots Reclaimed: <strong className="tabular-nums">{metrics.reclaimedCount}</strong>
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-rewe-iceBorder bg-rewe-ice px-3 py-1 text-xs font-semibold text-rewe-navy">
          <TrendingUp className="h-3.5 w-3.5" />
          Est. Capacity Lift:{' '}
          <strong className="tabular-nums">
            {metrics.estimatedCapacityLiftPct > 0
              ? `+${metrics.estimatedCapacityLiftPct}% live`
              : '+12–18% target'}
          </strong>
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-rewe-surface px-3 py-1 text-xs font-semibold text-rewe-midnight">
          <Clock className="h-3.5 w-3.5 text-rewe-navy" />
          Equinsa 120m Expiry Shield (id_estres=4)
        </span>
      </div>

      {/* Strict No-Unilateral-Revocation Guardrail Banner */}
      <div className="mt-3 flex items-start gap-2.5 rounded-xl border border-rewe-iceBorder bg-rewe-ice/50 px-3.5 py-2.5 text-xs text-rewe-navy">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rewe-navy" />
        <div>
          <span className="font-bold">No-Unilateral-Revocation Guardrail Active:</span> Reservations
          and fixed employee passes are never revoked automatically. Owners always confirm{' '}
          <strong>Release Spot</strong> or <strong>Keep Spot</strong> via a single-use HMAC-SHA256
          consent token.
        </div>
      </div>

      {feedback && (
        <div
          className={`mt-3 rounded-xl border px-3.5 py-2.5 text-xs font-medium ${
            feedback.kind === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-700'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Candidate List */}
      <div className="mt-4 space-y-2.5">
        {loading && candidates.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 bg-rewe-surface px-4 py-6 text-center text-xs text-slate-500">
            Scanning Equinsa reservations &amp; fixed passes for 120m Shield candidates…
          </div>
        ) : candidates.length === 0 ? (
          <div className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-slate-200 bg-rewe-surface px-4 py-6 text-xs text-slate-500">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            No unused reservations or idle fixed passes currently flagged.
          </div>
        ) : (
          candidates.map((candidate) => {
            const activeNudge = nudgeTokens[candidate.candidateId] || candidate.pendingNudge;
            const isBusy = busyCandidateId === candidate.candidateId;
            const isKept = candidate.status === 'KEPT';

            return (
              <div
                key={candidate.candidateId}
                className="flex flex-col justify-between gap-3 rounded-xl border border-slate-200 bg-rewe-surface/60 p-3.5 sm:flex-row sm:items-center"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-lg bg-rewe-navy px-2 py-0.5 font-mono text-xs font-bold text-rewe-lime">
                      {candidate.slotCode}
                    </span>
                    <span className="truncate text-sm font-bold text-rewe-midnight">
                      {candidate.ownerName}
                    </span>
                    <span className="font-mono text-xs text-slate-500">{candidate.label}</span>
                    <span
                      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${candidateBadgeClass(
                        candidate.status
                      )}`}
                    >
                      {candidateStatusLabel(candidate.status)}
                    </span>
                  </div>

                  <p className="text-xs text-slate-600">
                    {candidate.reason}
                    {candidate.elapsedMinutes !== null && (
                      <span className="ml-1.5 font-mono text-[11px] text-slate-500">
                        ({candidate.elapsedMinutes}m elapsed ·{' '}
                        {candidate.minutesToEquinsaExpiry ?? 0}m to Equinsa 120m expiry)
                      </span>
                    )}
                  </p>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {activeNudge ? (
                    <>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          void handleConsentResponse(candidate, activeNudge.token, 'release')
                        }
                        className="inline-flex items-center gap-1.5 rounded-xl bg-rewe-lime px-3 py-1.5 text-xs font-bold text-rewe-midnight shadow-sm transition hover:bg-rewe-limeHover disabled:opacity-50"
                      >
                        <Unlock className="h-3.5 w-3.5" />
                        Owner: Release Spot
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          void handleConsentResponse(candidate, activeNudge.token, 'keep')
                        }
                        className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-rewe-midnight transition hover:bg-slate-50 disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                        Owner: Keep Spot
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={isBusy || isKept}
                      onClick={() => void handleSendNudge(candidate)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-rewe-navy bg-white px-3 py-1.5 text-xs font-semibold text-rewe-navy transition hover:bg-rewe-ice disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Send className="h-3.5 w-3.5" />
                      {isKept ? 'Spot Kept' : isBusy ? 'Sending…' : 'Send Consent Nudge'}
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
