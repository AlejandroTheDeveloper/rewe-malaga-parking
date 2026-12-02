import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Bell,
  CheckCircle2,
  Clock,
  Code2,
  Copy,
  Eye,
  Mail,
  MessageSquare,
  RefreshCw,
  Save,
  Send,
  ShieldAlert,
  Zap,
} from 'lucide-react';
import { parkingApi } from '../api/client';
import { getFirebaseIdToken } from '../auth/firebase';
import type {
  NotificationConfig,
  NotificationDeliveryStatus,
  NotificationLogEntry,
  ParkingStatus,
} from '../types/parking';
import { formatDateTime } from '../utils/format';

type PreviewVariant = 'garage_full' | 'spots_reopened' | 'ev_turnaround_nudge';

interface AdaptiveCardFact {
  title: string;
  value: string;
}

interface AdaptiveCardPreviewData {
  event: string;
  title: string;
  subtitle: string;
  accentColor: string;
  facts: AdaptiveCardFact[];
  adaptiveCard: Record<string, unknown>;
  text?: string;
  source?: 'api' | 'local-fallback';
}

const EMPTY_CONFIG: NotificationConfig = {
  enabled: true,
  notifyOnFull: true,
  notifyOnAvailableAgain: true,
  cooldownMinutes: 30,
  teams: { enabled: false, webhookUrl: '' },
  email: {
    enabled: false,
    recipients: [],
    smtpHost: '',
    smtpPort: 587,
    smtpSecure: false,
    smtpUser: '',
    smtpPassword: '',
    hasSmtpPassword: false,
    fromAddress: '',
  },
};

const COOLDOWN_PRESETS = [15, 30, 60, 120] as const;

function statusBadgeClass(status: NotificationDeliveryStatus): string {
  switch (status) {
    case 'sent':
      return 'border-emerald-200 bg-emerald-50 text-emerald-700';
    case 'dry-run':
      return 'border-amber-200 bg-amber-50 text-amber-800';
    case 'failed':
      return 'border-rose-200 bg-rose-50 text-rose-700';
  }
}

function eventLabel(event: string): string {
  switch (event) {
    case 'garage_full':
      return 'Garage Full';
    case 'spots_reopened':
    case 'spots_available':
      return 'Spots Reopened';
    case 'ev_turnaround_nudge':
      return 'EV 4h Nudge';
    case 'test':
      return 'Test';
    default:
      return event;
  }
}

function buildLocalAdaptiveCardPreview(
  variant: PreviewVariant,
  status: ParkingStatus | null
): AdaptiveCardPreviewData {
  const tenant = status?.tenant || 'REWE digital Spain · Málaga TechPark PTA';
  const totalSpots = status?.totalSpots ?? 20;
  const availableSpots = status?.availableSpots ?? 0;
  const occupied = status?.occupiedByEmployees ?? Math.max(0, totalSpots - availableSpots);
  const reserved = status?.reservedForVisitorsToday ?? 0;
  const occupancyPct = status?.occupancyPercent ?? 100;
  const mode = status?.mode ?? 'mock';

  if (variant === 'ev_turnaround_nudge') {
    const title = 'REWE EV Charging 4-Hour Turnaround Reminder (PTA-01)';
    const subtitle =
      'Your EV charging session on bay PTA-01 has reached the 4-hour turnaround window. Please relocate your vehicle to a standard bay once charged so colleagues and visitors can charge.';
    const facts: AdaptiveCardFact[] = [
      { title: 'EV Bay', value: 'PTA-01' },
      { title: 'Policy', value: '4-hour EV charging turnaround (PTA-01 / PTA-02)' },
      { title: 'Driver / Visitor', value: 'Sample EV Visitor' },
      { title: 'Plate(s)', value: '1234EVX' },
      { title: 'Localizador', value: 'REW-EV01' },
    ];
    return {
      event: variant,
      title,
      subtitle,
      accentColor: 'warning',
      facts,
      source: 'local-fallback',
      adaptiveCard: {
        type: 'message',
        attachments: [
          {
            contentType: 'application/vnd.microsoft.card.adaptive',
            contentUrl: null,
            content: {
              $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
              type: 'AdaptiveCard',
              version: '1.4',
              body: [
                { type: 'TextBlock', text: title, weight: 'Bolder', size: 'Medium', color: 'warning', wrap: true },
                { type: 'TextBlock', text: subtitle, wrap: true, spacing: 'Small' },
                { type: 'FactSet', facts },
              ],
            },
          },
        ],
      },
    };
  }

  const isReopened = variant === 'spots_reopened';
  const reopenedCount = Math.max(1, availableSpots);
  const title = isReopened
    ? `REWE ParkingTA Update: ${reopenedCount} Spot(s) Available Again`
    : 'REWE ParkingTA Alert: Garage Full (0 spots available)';
  const subtitle = isReopened
    ? `Parking capacity has reopened at ${tenant}.`
    : `All ${totalSpots} spots at ${tenant} are currently occupied.`;
  const accentColor = isReopened ? 'good' : 'attention';
  const facts: AdaptiveCardFact[] = [
    { title: 'Tenant', value: tenant },
    { title: 'Total Spots', value: String(totalSpots) },
    { title: 'Available Spots', value: String(isReopened ? reopenedCount : 0) },
    { title: 'Employees Inside', value: String(isReopened ? occupied : totalSpots) },
    { title: 'Visitor Reservations', value: String(isReopened ? reserved : 0) },
    { title: 'Occupancy', value: `${isReopened ? occupancyPct : 100}%` },
    { title: 'Mode', value: mode },
  ];

  return {
    event: variant,
    title,
    subtitle,
    accentColor,
    facts,
    source: 'local-fallback',
    adaptiveCard: {
      type: 'message',
      attachments: [
        {
          contentType: 'application/vnd.microsoft.card.adaptive',
          contentUrl: null,
          content: {
            $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
            type: 'AdaptiveCard',
            version: '1.4',
            body: [
              { type: 'TextBlock', text: title, weight: 'Bolder', size: 'Medium', color: accentColor, wrap: true },
              { type: 'TextBlock', text: subtitle, wrap: true, spacing: 'Small' },
              { type: 'FactSet', facts },
            ],
          },
        },
      ],
    },
  };
}

function extractCardPreviewFromPayload(
  raw: Record<string, unknown>,
  fallbackVariant: PreviewVariant,
  status: ParkingStatus | null
): AdaptiveCardPreviewData {
  const candidate = (raw.preview && typeof raw.preview === 'object' ? raw.preview : raw) as Record<
    string,
    unknown
  >;
  if (
    typeof candidate.title === 'string' &&
    typeof candidate.subtitle === 'string' &&
    Array.isArray(candidate.facts) &&
    candidate.adaptiveCard &&
    typeof candidate.adaptiveCard === 'object'
  ) {
    return {
      event: typeof candidate.event === 'string' ? candidate.event : fallbackVariant,
      title: candidate.title,
      subtitle: candidate.subtitle,
      accentColor: typeof candidate.accentColor === 'string' ? candidate.accentColor : 'attention',
      facts: candidate.facts as AdaptiveCardFact[],
      adaptiveCard: candidate.adaptiveCard as Record<string, unknown>,
      text: typeof candidate.text === 'string' ? candidate.text : undefined,
      source: 'api',
    };
  }
  return buildLocalAdaptiveCardPreview(fallbackVariant, status);
}

export function NotificationsTab() {
  const [config, setConfig] = useState<NotificationConfig>(EMPTY_CONFIG);
  const [recipientsText, setRecipientsText] = useState('');
  const [smtpPasswordDraft, setSmtpPasswordDraft] = useState('');
  const [history, setHistory] = useState<NotificationLogEntry[]>([]);
  const [statusSnapshot, setStatusSnapshot] = useState<ParkingStatus | null>(null);

  const [previewVariant, setPreviewVariant] = useState<PreviewVariant>('garage_full');
  const [apiPreview, setApiPreview] = useState<AdaptiveCardPreviewData | null>(null);
  const [showRawJson, setShowRawJson] = useState(false);
  const [copiedJson, setCopiedJson] = useState(false);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testingChannel, setTestingChannel] = useState<'all' | 'teams' | 'email' | null>(null);
  const [toast, setToast] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const fetchPreviewFromBackend = useCallback(
    async (variant: PreviewVariant, status: ParkingStatus | null) => {
      try {
        const token = await getFirebaseIdToken();
        const res = await fetch(
          `/api/notifications/preview?event=${encodeURIComponent(variant)}`,
          {
            credentials: 'include',
            headers: {
              'Content-Type': 'application/json',
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
          }
        );
        if (res.status === 404 || !res.ok) {
          setApiPreview(null);
          return;
        }
        const json = (await res.json()) as Record<string, unknown>;
        setApiPreview(extractCardPreviewFromPayload(json, variant, status));
      } catch {
        setApiPreview(null);
      }
    },
    []
  );

  const loadNotificationsData = useCallback(async () => {
    setLoading(true);
    try {
      const [cfg, logs, currentStatus] = await Promise.all([
        parkingApi.getNotificationConfig(),
        parkingApi.getNotificationHistory(),
        parkingApi.getStatus().catch(() => null),
      ]);
      setConfig(cfg);
      setRecipientsText((cfg.email.recipients ?? []).join(', '));
      setSmtpPasswordDraft('');
      setHistory(logs);
      setStatusSnapshot(currentStatus);
      await fetchPreviewFromBackend(previewVariant, currentStatus);
    } catch (err) {
      setToast({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to load notification settings.',
      });
    } finally {
      setLoading(false);
    }
  }, [fetchPreviewFromBackend, previewVariant]);

  useEffect(() => {
    void loadNotificationsData();
  }, [loadNotificationsData]);

  const activePreview = useMemo(() => {
    if (apiPreview && apiPreview.event === previewVariant) {
      return apiPreview;
    }
    return buildLocalAdaptiveCardPreview(previewVariant, statusSnapshot);
  }, [apiPreview, previewVariant, statusSnapshot]);

  const handleSelectPreviewVariant = (variant: PreviewVariant) => {
    setPreviewVariant(variant);
    void fetchPreviewFromBackend(variant, statusSnapshot);
  };

  const buildPayload = (): NotificationConfig => {
    const parsedRecipients = recipientsText
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);

    const payload: NotificationConfig = {
      enabled: config.enabled,
      notifyOnFull: config.notifyOnFull,
      notifyOnAvailableAgain: config.notifyOnAvailableAgain,
      cooldownMinutes: Math.max(1, Number(config.cooldownMinutes) || 30),
      teams: {
        enabled: config.teams.enabled,
        webhookUrl: config.teams.webhookUrl.trim(),
      },
      email: {
        enabled: config.email.enabled,
        recipients: parsedRecipients,
        smtpHost: config.email.smtpHost.trim(),
        smtpPort: Math.max(1, Number(config.email.smtpPort) || 587),
        smtpSecure: config.email.smtpSecure,
        smtpUser: config.email.smtpUser.trim(),
        fromAddress: config.email.fromAddress.trim(),
      },
    };

    if (smtpPasswordDraft.trim()) {
      payload.email.smtpPassword = smtpPasswordDraft;
    }

    return payload;
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setToast(null);
    try {
      const updated = await parkingApi.updateNotificationConfig(buildPayload());
      setConfig(updated);
      setRecipientsText((updated.email.recipients ?? []).join(', '));
      setSmtpPasswordDraft('');
      setToast({ kind: 'success', text: 'Teams & Email notification settings saved.' });
    } catch (err) {
      setToast({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to save notification settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (channel: 'all' | 'teams' | 'email') => {
    setTestingChannel(channel);
    setToast(null);
    try {
      const updated = await parkingApi.updateNotificationConfig(buildPayload());
      setConfig(updated);
      setSmtpPasswordDraft('');

      const results = await parkingApi.testNotifications({ channel, simulateFull: true });
      const logs = await parkingApi.getNotificationHistory();
      setHistory(logs);

      const firstWithCard = results.find(
        (r) =>
          typeof (r as NotificationLogEntry & { adaptiveCardPreview?: unknown })
            .adaptiveCardPreview === 'object'
      ) as (NotificationLogEntry & { adaptiveCardPreview?: Record<string, unknown> }) | undefined;

      if (firstWithCard?.adaptiveCardPreview) {
        setApiPreview({
          ...buildLocalAdaptiveCardPreview('garage_full', statusSnapshot),
          adaptiveCard: firstWithCard.adaptiveCardPreview,
          source: 'api',
        });
        setPreviewVariant('garage_full');
      }

      const summary =
        results.length === 0
          ? 'No alert channels executed.'
          : results.map((r) => `${r.channel}: ${r.status}`).join(' · ');
      const anyFailed = results.some((r) => r.status === 'failed');
      setToast({
        kind: anyFailed ? 'error' : 'success',
        text: `Test Garage-Full alert completed (${summary}).`,
      });
    } catch (err) {
      setToast({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to send test alert.',
      });
    } finally {
      setTestingChannel(null);
    }
  };

  const handleCopyPreviewJson = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(activePreview.adaptiveCard, null, 2));
      setCopiedJson(true);
      setTimeout(() => setCopiedJson(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  if (loading) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500 shadow-sm">
        Loading Teams &amp; Email notifications center…
      </div>
    );
  }

  const accentBorderClass =
    activePreview.accentColor === 'good'
      ? 'border-l-emerald-500'
      : activePreview.accentColor === 'warning'
        ? 'border-l-amber-500'
        : 'border-l-rose-600';

  const accentTitleClass =
    activePreview.accentColor === 'good'
      ? 'text-emerald-700'
      : activePreview.accentColor === 'warning'
        ? 'text-amber-700'
        : 'text-rose-700';

  return (
    <div className="space-y-6">
      {/* Top Action Header + 1-Click Test + EV Turnaround Badge */}
      <section className="rounded-2xl bg-rewe-navy p-5 text-white shadow-md sm:p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-rewe-lime px-3 py-1 text-xs font-bold text-rewe-midnight">
                <Bell className="h-3.5 w-3.5" />
                Notifications Center
              </span>
              <span
                className="inline-flex items-center gap-1.5 rounded-full border border-rewe-lime/40 bg-rewe-midnight/60 px-3 py-1 text-xs font-semibold text-rewe-ice"
                title="EV bays PTA-01 and PTA-02 trigger a 4-hour turnaround nudge"
              >
                <Zap className="h-3.5 w-3.5 text-rewe-lime" />
                EV 4-Hour Turnaround Nudge Active (PTA-01 / PTA-02)
              </span>
            </div>
            <h2 className="text-lg font-bold text-white sm:text-xl">
              Microsoft Teams &amp; SMTP Garage-Full Alerting
            </h2>
            <p className="text-xs text-rewe-muted">
              Configure real-time Teams Adaptive Cards, SMTP email recipients, anti-spam cooldowns,
              and preview the exact card payload before dispatching.
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={testingChannel !== null || saving}
              onClick={() => handleTest('all')}
              className="inline-flex items-center gap-2 rounded-full bg-rewe-lime px-5 py-2.5 text-sm font-extrabold text-rewe-midnight shadow-sm transition hover:bg-rewe-limeHover active:scale-[0.99] disabled:opacity-60"
            >
              <Send className="h-4 w-4" />
              {testingChannel === 'all'
                ? 'Sending Alert…'
                : 'Test Garage-Full Alert (Teams + Email)'}
            </button>
          </div>
        </div>
      </section>

      {toast && (
        <div
          role="status"
          className={`flex items-center gap-2 rounded-2xl border px-4 py-3 text-sm font-medium ${
            toast.kind === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          {toast.kind === 'success' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" />
          ) : (
            <ShieldAlert className="h-4 w-4 shrink-0" />
          )}
          <span>{toast.text}</span>
        </div>
      )}

      {/* Live Teams Adaptive Card Preview */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-3">
            <span className="rounded-xl bg-rewe-ice p-2 text-rewe-navy">
              <Eye className="h-4 w-4" />
            </span>
            <div>
              <h3 className="text-base font-semibold text-rewe-midnight">
                Live Teams Adaptive Card Preview
              </h3>
              <p className="text-xs text-slate-500">
                Exact Adaptive Card v1.4 payload delivered to Microsoft Teams Workflows{' '}
                <span className="font-mono text-[11px] text-slate-400">
                  ({activePreview.source === 'api' ? 'live API preview' : 'standalone preview'})
                </span>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: 'garage_full', label: 'Garage Full' },
                { id: 'spots_reopened', label: 'Spots Reopened' },
                { id: 'ev_turnaround_nudge', label: 'EV 4h Nudge' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => handleSelectPreviewVariant(tab.id)}
                className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                  previewVariant === tab.id
                    ? 'bg-rewe-navy text-rewe-lime'
                    : 'border border-slate-200 bg-rewe-surface text-slate-600 hover:bg-rewe-ice/60'
                }`}
              >
                {tab.label}
              </button>
            ))}

            <button
              type="button"
              onClick={() => setShowRawJson((prev) => !prev)}
              className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-semibold text-rewe-navy hover:bg-rewe-ice/50"
            >
              <Code2 className="h-3.5 w-3.5" />
              {showRawJson ? 'Card View' : 'JSON Payload'}
            </button>
          </div>
        </div>

        <div className="mt-4">
          {showRawJson ? (
            <div className="relative rounded-2xl bg-rewe-midnight p-4 text-xs text-rewe-ice">
              <button
                type="button"
                onClick={() => void handleCopyPreviewJson()}
                className="absolute right-3 top-3 inline-flex items-center gap-1 rounded-full border border-white/20 bg-white/10 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-white/20"
              >
                <Copy className="h-3 w-3" />
                {copiedJson ? 'Copied' : 'Copy JSON'}
              </button>
              <pre className="max-h-72 overflow-auto pr-20 font-mono leading-relaxed">
                {JSON.stringify(activePreview.adaptiveCard, null, 2)}
              </pre>
            </div>
          ) : (
            <div className="rounded-2xl border border-slate-200 bg-rewe-surface p-4 sm:p-5">
              <div className="mb-2.5 flex items-center justify-between text-[11px] text-slate-500">
                <span className="inline-flex items-center gap-1.5 font-semibold text-rewe-navy">
                  <MessageSquare className="h-3.5 w-3.5" />
                  REWE ParkingTA Bot · Microsoft Teams Channel
                </span>
                <span className="rounded bg-white px-2 py-0.5 font-mono text-[10px] text-slate-500">
                  AdaptiveCard v1.4
                </span>
              </div>

              <div
                className={`rounded-xl border border-slate-200 border-l-4 ${accentBorderClass} bg-white p-4 shadow-sm`}
              >
                <h4 className={`text-sm font-bold ${accentTitleClass}`}>
                  {activePreview.title}
                </h4>
                <p className="mt-1 text-xs text-slate-600">{activePreview.subtitle}</p>

                <dl className="mt-3 grid gap-x-6 gap-y-1.5 border-t border-slate-100 pt-3 text-xs sm:grid-cols-2">
                  {activePreview.facts.map((fact) => (
                    <div key={fact.title} className="flex items-center justify-between gap-2">
                      <dt className="text-slate-500">{fact.title}</dt>
                      <dd className="font-semibold text-rewe-midnight">{fact.value}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Settings Form */}
      <form onSubmit={handleSave} className="space-y-6">
        {/* Trigger Rules & Cooldown */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div className="flex items-center gap-3">
              <span className="rounded-xl bg-rewe-navy p-2 text-rewe-lime">
                <Clock className="h-4 w-4" />
              </span>
              <div>
                <h3 className="text-base font-semibold text-rewe-midnight">
                  Trigger Rules &amp; Cooldown Controls
                </h3>
                <p className="text-xs text-slate-500">
                  Prevent alert fatigue with configurable cooldown windows between garage-full alerts
                </p>
              </div>
            </div>

            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-rewe-midnight">
              <input
                type="checkbox"
                checked={config.enabled}
                onChange={(e) => setConfig((prev) => ({ ...prev, enabled: e.target.checked }))}
                className="h-4 w-4 rounded border-slate-300 text-rewe-navy focus:ring-rewe-navy"
              />
              Enable Notifications
            </label>
          </div>

          <div className="mt-4 grid gap-4 sm:grid-cols-3">
            <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-rewe-surface p-3.5 text-xs">
              <input
                type="checkbox"
                checked={config.notifyOnFull}
                onChange={(e) => setConfig((prev) => ({ ...prev, notifyOnFull: e.target.checked }))}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-rewe-navy focus:ring-rewe-navy"
              />
              <div>
                <div className="font-semibold text-rewe-midnight">Notify when Garage Full</div>
                <div className="text-slate-500">Trigger when free spots reach 0</div>
              </div>
            </label>

            <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-rewe-surface p-3.5 text-xs">
              <input
                type="checkbox"
                checked={config.notifyOnAvailableAgain}
                onChange={(e) =>
                  setConfig((prev) => ({ ...prev, notifyOnAvailableAgain: e.target.checked }))
                }
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-rewe-navy focus:ring-rewe-navy"
              />
              <div>
                <div className="font-semibold text-rewe-midnight">Notify when Spots Reopen</div>
                <div className="text-slate-500">Send recovery alert when bays free up</div>
              </div>
            </label>

            <div className="rounded-xl border border-slate-200 bg-rewe-surface p-3.5">
              <label
                htmlFor="notif-cooldown"
                className="block text-xs font-semibold text-rewe-midnight"
              >
                Cooldown (minutes)
              </label>
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                <input
                  id="notif-cooldown"
                  type="number"
                  min={1}
                  max={1440}
                  value={config.cooldownMinutes}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      cooldownMinutes: Math.max(1, Number(e.target.value) || 1),
                    }))
                  }
                  className="w-20 rounded-xl border border-slate-300 bg-white px-2.5 py-1 font-mono text-sm font-semibold text-rewe-midnight focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
                />
                <div className="flex flex-wrap gap-1">
                  {COOLDOWN_PRESETS.map((mins) => (
                    <button
                      key={mins}
                      type="button"
                      onClick={() => setConfig((prev) => ({ ...prev, cooldownMinutes: mins }))}
                      className={`rounded-full px-2 py-0.5 text-[11px] font-semibold transition ${
                        config.cooldownMinutes === mins
                          ? 'bg-rewe-navy text-rewe-lime'
                          : 'border border-slate-200 bg-white text-slate-600 hover:bg-rewe-ice/60'
                      }`}
                    >
                      {mins}m
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        <div className="grid gap-6 lg:grid-cols-2">
          {/* Microsoft Teams */}
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <div className="flex items-center gap-3">
                <span className="rounded-xl bg-rewe-ice p-2 text-rewe-navy">
                  <MessageSquare className="h-4 w-4" />
                </span>
                <div>
                  <h3 className="text-base font-semibold text-rewe-midnight">Microsoft Teams</h3>
                  <p className="text-xs text-slate-500">Adaptive Card via Teams Workflows / Webhook</p>
                </div>
              </div>

              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-rewe-midnight">
                <input
                  type="checkbox"
                  checked={config.teams.enabled}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      teams: { ...prev.teams, enabled: e.target.checked },
                    }))
                  }
                  className="h-4 w-4 rounded border-slate-300 text-rewe-navy focus:ring-rewe-navy"
                />
                Enabled
              </label>
            </div>

            <div className="mt-4 space-y-4">
              <div>
                <label
                  htmlFor="notif-teams-webhook"
                  className="mb-1 block text-xs font-semibold text-slate-700"
                >
                  Teams Webhook URL
                </label>
                <input
                  id="notif-teams-webhook"
                  type="url"
                  value={config.teams.webhookUrl}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      teams: { ...prev.teams, webhookUrl: e.target.value },
                    }))
                  }
                  placeholder="https://prod-xx.westeurope.logic.azure.com/workflows/..."
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-xs text-rewe-midnight focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
                />
                <p className="mt-1 text-[11px] text-slate-400">
                  Supports Teams Workflows &amp; Incoming Webhook URLs. Leave blank to run in dry-run mode.
                </p>
              </div>

              <button
                type="button"
                disabled={testingChannel !== null || saving}
                onClick={() => handleTest('teams')}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-rewe-navy transition hover:bg-rewe-ice/50 disabled:opacity-60"
              >
                <Send className="h-3.5 w-3.5" />
                {testingChannel === 'teams' ? 'Testing Teams…' : 'Test Teams Card'}
              </button>
            </div>
          </section>

          {/* Email (SMTP) */}
          <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <div className="flex items-center gap-3">
                <span className="rounded-xl bg-rewe-ice p-2 text-rewe-navy">
                  <Mail className="h-4 w-4" />
                </span>
                <div>
                  <h3 className="text-base font-semibold text-rewe-midnight">Email (SMTP)</h3>
                  <p className="text-xs text-slate-500">HTML &amp; text alerts via SMTP relay</p>
                </div>
              </div>

              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-rewe-midnight">
                <input
                  type="checkbox"
                  checked={config.email.enabled}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      email: { ...prev.email, enabled: e.target.checked },
                    }))
                  }
                  className="h-4 w-4 rounded border-slate-300 text-rewe-navy focus:ring-rewe-navy"
                />
                Enabled
              </label>
            </div>

            <div className="mt-4 space-y-3">
              <div>
                <label
                  htmlFor="notif-email-recipients"
                  className="mb-1 block text-xs font-semibold text-slate-700"
                >
                  Recipients (comma-separated)
                </label>
                <input
                  id="notif-email-recipients"
                  type="text"
                  value={recipientsText}
                  onChange={(e) => setRecipientsText(e.target.value)}
                  placeholder="facility@rewe-group.com, reception@rewe-group.com"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-rewe-midnight focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label
                    htmlFor="notif-smtp-host"
                    className="mb-1 block text-xs font-semibold text-slate-700"
                  >
                    SMTP Host
                  </label>
                  <input
                    id="notif-smtp-host"
                    type="text"
                    value={config.email.smtpHost}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        email: { ...prev.email, smtpHost: e.target.value },
                      }))
                    }
                    placeholder="smtp.office365.com"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-rewe-midnight focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
                  />
                </div>
                <div>
                  <label
                    htmlFor="notif-smtp-port"
                    className="mb-1 block text-xs font-semibold text-slate-700"
                  >
                    Port
                  </label>
                  <input
                    id="notif-smtp-port"
                    type="number"
                    min={1}
                    max={65535}
                    value={config.email.smtpPort}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        email: { ...prev.email, smtpPort: Number(e.target.value) || 587 },
                      }))
                    }
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 font-mono text-xs text-rewe-midnight focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="notif-smtp-user"
                    className="mb-1 block text-xs font-semibold text-slate-700"
                  >
                    SMTP Username
                  </label>
                  <input
                    id="notif-smtp-user"
                    type="text"
                    value={config.email.smtpUser}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        email: { ...prev.email, smtpUser: e.target.value },
                      }))
                    }
                    placeholder="alerts@rewe-group.com"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-rewe-midnight focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
                  />
                </div>
                <div>
                  <label
                    htmlFor="notif-smtp-pass"
                    className="mb-1 block text-xs font-semibold text-slate-700"
                  >
                    SMTP Password
                  </label>
                  <input
                    id="notif-smtp-pass"
                    type="password"
                    value={smtpPasswordDraft}
                    onChange={(e) => setSmtpPasswordDraft(e.target.value)}
                    placeholder={config.email.hasSmtpPassword ? '•••••••• (saved)' : 'Enter password'}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-rewe-midnight focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2 sm:items-end">
                <div>
                  <label
                    htmlFor="notif-smtp-from"
                    className="mb-1 block text-xs font-semibold text-slate-700"
                  >
                    From Address
                  </label>
                  <input
                    id="notif-smtp-from"
                    type="text"
                    value={config.email.fromAddress}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        email: { ...prev.email, fromAddress: e.target.value },
                      }))
                    }
                    placeholder="REWE ParkingTA <parking@rewe-group.com>"
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-rewe-midnight focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
                  />
                </div>
                <label className="inline-flex cursor-pointer items-center gap-2 py-2 text-xs font-semibold text-slate-700">
                  <input
                    type="checkbox"
                    checked={config.email.smtpSecure}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        email: { ...prev.email, smtpSecure: e.target.checked },
                      }))
                    }
                    className="h-4 w-4 rounded border-slate-300 text-rewe-navy focus:ring-rewe-navy"
                  />
                  Use TLS (port 465)
                </label>
              </div>

              <button
                type="button"
                disabled={testingChannel !== null || saving}
                onClick={() => handleTest('email')}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-rewe-navy transition hover:bg-rewe-ice/50 disabled:opacity-60"
              >
                <Send className="h-3.5 w-3.5" />
                {testingChannel === 'email' ? 'Testing Email…' : 'Test Email'}
              </button>
            </div>
          </section>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving || testingChannel !== null}
            className="inline-flex items-center gap-2 rounded-full bg-rewe-navy px-6 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-rewe-navyLight disabled:opacity-60"
          >
            <Save className="h-4 w-4 text-rewe-lime" />
            {saving ? 'Saving Settings…' : 'Save Settings'}
          </button>
        </div>
      </form>

      {/* Delivery History Table */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <div>
            <h3 className="text-base font-semibold text-rewe-midnight">
              Recent Delivery History ({history.length})
            </h3>
            <p className="text-xs text-slate-500">
              Latest Teams Adaptive Card and SMTP Email dispatches (sent, dry-run, failed)
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadNotificationsData()}
            className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-semibold text-rewe-navy hover:bg-rewe-ice/50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>

        {history.length === 0 ? (
          <div className="px-6 py-10 text-center text-sm text-slate-500">
            No notifications dispatched yet. Use &ldquo;Test Garage-Full Alert (Teams + Email)&rdquo;
            above to verify delivery.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-rewe-surface text-xs font-semibold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-6 py-3">Timestamp</th>
                  <th className="px-6 py-3">Event</th>
                  <th className="px-6 py-3">Channel</th>
                  <th className="px-6 py-3">Status</th>
                  <th className="px-6 py-3">Summary &amp; Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {history.map((entry) => (
                  <tr key={entry.id} className="hover:bg-slate-50/70">
                    <td className="whitespace-nowrap px-6 py-3.5 tabular-nums text-xs text-slate-600">
                      {formatDateTime(entry.timestamp)}
                    </td>
                    <td className="whitespace-nowrap px-6 py-3.5 text-xs font-semibold text-rewe-midnight">
                      {eventLabel(entry.event)}
                    </td>
                    <td className="whitespace-nowrap px-6 py-3.5 text-xs font-medium capitalize text-slate-700">
                      {entry.channel === 'teams' ? 'Microsoft Teams' : 'Email'}
                    </td>
                    <td className="whitespace-nowrap px-6 py-3.5">
                      <span
                        className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold ${statusBadgeClass(
                          entry.status
                        )}`}
                      >
                        {entry.status}
                      </span>
                    </td>
                    <td className="px-6 py-3.5 text-xs text-slate-700">
                      <div className="font-medium text-rewe-midnight">{entry.summary}</div>
                      {entry.details && <div className="mt-0.5 text-slate-500">{entry.details}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
