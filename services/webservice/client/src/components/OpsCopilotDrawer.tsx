import { useEffect, useState, type FormEvent } from 'react';
import {
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Loader2,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  X,
  Zap,
} from 'lucide-react';
import { getFirebaseIdToken } from '../auth/firebase';
import { formatDateTime } from '../utils/format';

interface OpsCopilotDrawerProps {
  open: boolean;
  onClose: () => void;
  onDataChanged?: () => void;
}

interface McpToolStep {
  tool: string;
  args: Record<string, unknown>;
  result: unknown;
  error?: string;
  durationMs: number;
}

interface BookingPlan {
  guestName: string;
  guestEmail: string;
  licensePlate?: string;
  targetSlot: string;
  vehicleType: 'standard' | 'electric' | 'disabled';
  startTime: string;
  endTime: string;
  notes?: string;
  spotChecks?: {
    requestedVehicleType?: string;
    matchingAvailableCount?: number | null;
    totalAvailableCount?: number | null;
    strictTypeIsolation?: boolean;
  };
  policy: string;
}

interface PendingPlan {
  phase: 'plan';
  requiresConfirmation: boolean;
  planId: string;
  bookingPlan: BookingPlan;
}

interface CopilotResponse {
  reply: string;
  steps: McpToolStep[];
  pendingPlan: PendingPlan | null;
  engine?: string;
}

interface TurnEntry {
  id: string;
  prompt: string;
  reply: string;
  steps: McpToolStep[];
  engine?: string;
}

const PRESET_PROMPTS = [
  'Check EV spots in Málaga PTA and generate a 2-day visitor link for Laura from Cologne',
  'Reserve an EV spot for Jonas tomorrow 09:00-17:00 plate EV1234',
  'Test a garage full alert on Teams',
];

async function mcpFetch<T>(path: string, body: unknown): Promise<T> {
  const token = await getFirebaseIdToken();
  const res = await fetch(path, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = { error: text };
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

export function OpsCopilotDrawer({ open, onClose, onDataChanged }: OpsCopilotDrawerProps) {
  const [prompt, setPrompt] = useState('');
  const [running, setRunning] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [turns, setTurns] = useState<TurnEntry[]>([]);
  const [pendingPlan, setPendingPlan] = useState<PendingPlan | null>(null);
  const [commitSuccess, setCommitSuccess] = useState<string | null>(null);
  const [expandedOutputs, setExpandedOutputs] = useState<Record<string, boolean>>({});
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const toggleOutput = (key: string) => {
    setExpandedOutputs((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const copyText = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedUrl(value);
      setTimeout(() => setCopiedUrl(null), 2000);
    } catch {
      // Ignore clipboard failures in restricted contexts
    }
  };

  const runPrompt = async (inputPrompt: string) => {
    const clean = inputPrompt.trim();
    if (!clean || running) return;

    setRunning(true);
    setError(null);
    setCommitSuccess(null);

    try {
      const history = turns.slice(-4).flatMap((t) => [
        { role: 'user', content: t.prompt },
        { role: 'assistant', content: t.reply },
      ]);

      const data = await mcpFetch<CopilotResponse>('/api/mcp/copilot', {
        prompt: clean,
        history,
      });

      const entry: TurnEntry = {
        id: `turn-${Date.now()}`,
        prompt: clean,
        reply: data.reply,
        steps: Array.isArray(data.steps) ? data.steps : [],
        engine: data.engine,
      };

      setTurns((prev) => [...prev, entry]);
      setPendingPlan(data.pendingPlan ?? null);
      setPrompt('');

      const mutated = entry.steps.some(
        (s) =>
          !s.error &&
          (s.tool === 'create_visitor_invite' || s.tool === 'trigger_capacity_alert')
      );
      if (mutated) {
        onDataChanged?.();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ops Copilot request failed.');
    } finally {
      setRunning(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runPrompt(prompt);
  };

  const handleConfirmCommit = async () => {
    if (!pendingPlan || committing) return;
    setCommitting(true);
    setError(null);
    setCommitSuccess(null);

    try {
      const bp = pendingPlan.bookingPlan;
      const response = await mcpFetch<{
        ok: boolean;
        tool: string;
        durationMs?: number;
        result: {
          phase: string;
          reservation?: {
            id?: string;
            localizador?: string;
            slotCode?: string;
            plazaAsignada?: string;
          };
        };
      }>('/api/mcp', {
        tool: 'plan_and_commit_reservation',
        args: {
          guestName: bp.guestName,
          guestEmail: bp.guestEmail,
          ...(bp.licensePlate ? { licensePlate: bp.licensePlate } : {}),
          vehicleType: bp.vehicleType,
          startTime: bp.startTime,
          endTime: bp.endTime,
          ...(bp.notes ? { notes: bp.notes } : {}),
          confirm: true,
        },
      });

      const resv = response.result?.reservation;
      const code = resv?.localizador || resv?.id || pendingPlan.planId;
      const slot = resv?.plazaAsignada || resv?.slotCode || bp.targetSlot;

      setTurns((prev) => [
        ...prev,
        {
          id: `commit-${Date.now()}`,
          prompt: `Confirm & Commit Plan ${pendingPlan.planId}`,
          reply: `Reservation committed! Localizador ${code} assigned to ${bp.vehicleType.toUpperCase()} bay ${slot}.`,
          steps: [
            {
              tool: 'plan_and_commit_reservation',
              args: {
                guestName: bp.guestName,
                vehicleType: bp.vehicleType,
                confirm: true,
              },
              result: response.result,
              durationMs: response.durationMs ?? 0,
            },
          ],
        },
      ]);
      setPendingPlan(null);
      setCommitSuccess(`Committed ${code} on bay ${slot}`);
      onDataChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to commit reservation plan.');
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-rewe-midnight/50 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ops-copilot-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside className="flex h-full w-full max-w-2xl flex-col bg-rewe-surface shadow-2xl">
        {/* REWE Navy Header */}
        <header className="flex items-center justify-between border-b border-white/10 bg-rewe-navy px-6 py-4 text-white">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-rewe-lime/15 text-rewe-lime ring-1 ring-rewe-lime/30">
              <Bot className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 id="ops-copilot-title" className="text-base font-bold tracking-tight">
                  REWE Ops Copilot
                </h2>
                <span className="rounded-full border border-rewe-lime/40 bg-rewe-lime/15 px-2 py-0.5 font-mono text-[10px] font-bold text-rewe-lime">
                  rewe-parking-mcp
                </span>
              </div>
              <p className="text-xs text-rewe-muted">
                MCP-powered operations assistant with Plan–Commit Guardrails
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Ops Copilot"
            className="rounded-lg p-1.5 text-white/70 transition hover:bg-white/10 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </header>

        {/* Preset Demo Prompts */}
        <div className="border-b border-slate-200 bg-white px-6 py-3">
          <div className="mb-2 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500">
            <Sparkles className="h-3.5 w-3.5 text-rewe-navy" />
            <span>Quick Demo Prompts</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {PRESET_PROMPTS.map((preset) => (
              <button
                key={preset}
                type="button"
                disabled={running}
                onClick={() => {
                  setPrompt(preset);
                  void runPrompt(preset);
                }}
                className="rounded-xl border border-rewe-iceBorder bg-rewe-ice/60 px-3 py-1.5 text-left text-xs font-medium text-rewe-navy transition hover:bg-rewe-ice disabled:opacity-50"
              >
                {preset}
              </button>
            ))}
          </div>
        </div>

        {/* Scrollable Trace & Conversation Area */}
        <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
          {turns.length === 0 && !running && (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-center">
              <Terminal className="mx-auto mb-2 h-7 w-7 text-rewe-navy/60" />
              <p className="text-sm font-semibold text-rewe-midnight">
                Ready for Málaga TechPark PTA MCP orchestration
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Click a preset above or ask to inspect EV/PMR bays, generate visitor links,
                plan reservations, or test Teams/Email capacity alerts.
              </p>
            </div>
          )}

          {turns.map((turn) => (
            <div key={turn.id} className="space-y-3">
              {/* User Prompt Bubble */}
              <div className="flex justify-end">
                <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-rewe-navy px-4 py-2.5 text-xs font-medium text-white shadow-sm">
                  {turn.prompt}
                </div>
              </div>

              {/* MCP Tool Trace Cards */}
              {turn.steps.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    <span className="inline-flex items-center gap-1.5">
                      <Terminal className="h-3.5 w-3.5 text-rewe-navy" />
                      MCP Tool Trace ({turn.steps.length})
                    </span>
                    {turn.engine && (
                      <span className="font-mono text-[10px] font-semibold text-slate-400">
                        {turn.engine}
                      </span>
                    )}
                  </div>

                  {turn.steps.map((step, idx) => {
                    const key = `${turn.id}-step-${idx}`;
                    const expanded = Boolean(expandedOutputs[key]);
                    const inviteObj =
                      step.tool === 'create_visitor_invite' &&
                      step.result &&
                      typeof step.result === 'object' &&
                      'invite' in step.result
                        ? (step.result as { invite?: { inviteUrl?: string } }).invite
                        : undefined;

                    return (
                      <div
                        key={key}
                        className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm"
                      >
                        <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/80 px-3.5 py-2">
                          <div className="flex items-center gap-2">
                            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-rewe-navy text-[10px] font-bold text-rewe-lime">
                              {idx + 1}
                            </span>
                            <code className="font-mono text-xs font-bold text-rewe-midnight">
                              {step.tool}
                            </code>
                            {step.error ? (
                              <span className="rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-semibold text-red-700">
                                error
                              </span>
                            ) : (
                              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                                ok
                              </span>
                            )}
                          </div>
                          <span className="font-mono text-[10px] text-slate-500">
                            {step.durationMs} ms
                          </span>
                        </div>

                        <div className="space-y-2 px-3.5 py-2.5 text-xs">
                          <div>
                            <span className="font-semibold text-slate-500">Inputs: </span>
                            <code className="break-all font-mono text-[11px] text-slate-700">
                              {JSON.stringify(step.args)}
                            </code>
                          </div>

                          {inviteObj?.inviteUrl && (
                            <div className="flex items-center justify-between gap-2 rounded-lg border border-rewe-iceBorder bg-rewe-ice/50 px-2.5 py-1.5">
                              <span className="truncate font-mono text-[11px] font-semibold text-rewe-navy">
                                {inviteObj.inviteUrl}
                              </span>
                              <button
                                type="button"
                                onClick={() => void copyText(inviteObj.inviteUrl!)}
                                className="inline-flex shrink-0 items-center gap-1 rounded-md bg-white px-2 py-1 text-[11px] font-semibold text-rewe-navy shadow-sm hover:bg-slate-50"
                              >
                                {copiedUrl === inviteObj.inviteUrl ? (
                                  <>
                                    <Check className="h-3 w-3 text-emerald-600" />
                                    Copied
                                  </>
                                ) : (
                                  <>
                                    <Copy className="h-3 w-3" />
                                    Copy
                                  </>
                                )}
                              </button>
                            </div>
                          )}

                          <button
                            type="button"
                            onClick={() => toggleOutput(key)}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-rewe-navy hover:underline"
                          >
                            {expanded ? (
                              <ChevronDown className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5" />
                            )}
                            {expanded ? 'Hide Output JSON' : 'Inspect Output JSON'}
                          </button>

                          {expanded && (
                            <pre className="max-h-52 overflow-auto rounded-lg bg-rewe-midnight p-3 font-mono text-[11px] text-slate-100">
                              {JSON.stringify(step.result, null, 2)}
                            </pre>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Assistant Reply */}
              <div className="rounded-2xl rounded-tl-sm border border-slate-200 bg-white px-4 py-3 text-xs leading-relaxed text-rewe-midnight shadow-sm">
                <div className="mb-1 flex items-center gap-1.5 font-bold text-rewe-navy">
                  <Bot className="h-3.5 w-3.5" />
                  <span>Ops Copilot</span>
                </div>
                <div className="whitespace-pre-wrap">{turn.reply}</div>
              </div>
            </div>
          ))}

          {/* Plan-Commit Guardrail Card */}
          {pendingPlan && (
            <div className="overflow-hidden rounded-2xl border-2 border-amber-300 bg-white shadow-md">
              <div className="flex items-center justify-between border-b border-amber-200 bg-amber-50 px-4 py-3">
                <div className="flex items-center gap-2">
                  <ShieldAlert className="h-5 w-5 text-amber-700" />
                  <div>
                    <h3 className="text-xs font-bold uppercase tracking-wide text-amber-900">
                      Plan–Commit Guardrail · Confirmation Required
                    </h3>
                    <p className="text-[11px] text-amber-700">
                      Dry-run plan {pendingPlan.planId} · Policy:{' '}
                      {pendingPlan.bookingPlan.policy}
                    </p>
                  </div>
                </div>
                <span className="rounded-full bg-amber-200/70 px-2.5 py-0.5 font-mono text-[10px] font-bold text-amber-900">
                  NO STATE MUTATED
                </span>
              </div>

              <div className="space-y-3 p-4 text-xs">
                <div className="grid grid-cols-2 gap-3 rounded-xl bg-rewe-surface p-3">
                  <div>
                    <div className="text-[10px] font-semibold uppercase text-slate-500">
                      Visitor
                    </div>
                    <div className="font-bold text-rewe-midnight">
                      {pendingPlan.bookingPlan.guestName}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-semibold uppercase text-slate-500">
                      Target Bay &amp; Type
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="rounded bg-rewe-ice px-2 py-0.5 font-mono font-bold text-rewe-navy">
                        {pendingPlan.bookingPlan.targetSlot}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-800">
                        {pendingPlan.bookingPlan.vehicleType === 'electric' && (
                          <Zap className="h-3 w-3" />
                        )}
                        {pendingPlan.bookingPlan.vehicleType}
                      </span>
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-semibold uppercase text-slate-500">
                      Start
                    </div>
                    <div className="font-medium text-slate-700">
                      {formatDateTime(pendingPlan.bookingPlan.startTime)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] font-semibold uppercase text-slate-500">
                      End
                    </div>
                    <div className="font-medium text-slate-700">
                      {formatDateTime(pendingPlan.bookingPlan.endTime)}
                    </div>
                  </div>
                </div>

                {pendingPlan.bookingPlan.licensePlate && (
                  <div className="flex items-center gap-2">
                    <span className="text-slate-500">License Plate:</span>
                    <span className="plate-chip px-2 py-0.5">
                      {pendingPlan.bookingPlan.licensePlate}
                    </span>
                  </div>
                )}

                <div className="flex items-center gap-1.5 text-[11px] text-emerald-700">
                  <ShieldCheck className="h-4 w-4 shrink-0" />
                  <span>
                    EV/PMR bay isolation verified (matching bays available:{' '}
                    {pendingPlan.bookingPlan.spotChecks?.matchingAvailableCount ?? 'auto-checked'})
                  </span>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    disabled={committing}
                    onClick={() => setPendingPlan(null)}
                    className="rounded-full border border-slate-300 bg-white px-4 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    Discard Plan
                  </button>
                  <button
                    type="button"
                    disabled={committing}
                    onClick={() => void handleConfirmCommit()}
                    className="inline-flex items-center gap-1.5 rounded-full bg-rewe-navy px-4 py-1.5 text-xs font-bold text-white shadow-sm transition hover:bg-rewe-navyLight disabled:opacity-60"
                  >
                    {committing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-rewe-lime" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5 text-rewe-lime" />
                    )}
                    <span>Confirm &amp; Commit Reservation</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {commitSuccess && (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-800">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              <span>{commitSuccess}</span>
            </div>
          )}

          {running && (
            <div className="flex items-center gap-2 rounded-xl border border-rewe-iceBorder bg-rewe-ice/50 px-4 py-3 text-xs font-semibold text-rewe-navy">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Executing MCP tool chain…</span>
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-700">
              {error}
            </div>
          )}
        </div>

        {/* Prompt Composer */}
        <form
          onSubmit={handleSubmit}
          className="border-t border-slate-200 bg-white px-6 py-4"
        >
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={prompt}
              disabled={running}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Ask Ops Copilot (e.g. Check EV spots, create visitor link, reserve PMR bay)…"
              className="flex-1 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-rewe-midnight placeholder:text-slate-400 focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20 disabled:bg-slate-50"
            />
            <button
              type="submit"
              disabled={running || !prompt.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-rewe-navy px-4 py-2.5 text-xs font-bold text-white shadow-sm transition hover:bg-rewe-navyLight disabled:opacity-50"
            >
              {running ? (
                <Loader2 className="h-4 w-4 animate-spin text-rewe-lime" />
              ) : (
                <Send className="h-4 w-4 text-rewe-lime" />
              )}
              <span>Run</span>
            </button>
          </div>
        </form>
      </aside>
    </div>
  );
}
