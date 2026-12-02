import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Bell,
  CheckCircle2,
  Mail,
  MessageSquare,
  RefreshCw,
  Save,
  Send,
  ShieldAlert,
} from 'lucide-react';
import { parkingApi } from '../api/client';
import type {
  NotificationConfig,
  NotificationDeliveryStatus,
  NotificationLogEntry,
} from '../types/parking';
import { formatDateTime } from '../utils/format';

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
    case 'test':
      return 'Test';
    default:
      return event;
  }
}

export function AlertsTab() {
  const [config, setConfig] = useState<NotificationConfig>(EMPTY_CONFIG);
  const [recipientsText, setRecipientsText] = useState('');
  const [smtpPasswordDraft, setSmtpPasswordDraft] = useState('');
  const [history, setHistory] = useState<NotificationLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testingChannel, setTestingChannel] = useState<'all' | 'teams' | 'email' | null>(null);
  const [toast, setToast] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const loadAlertsData = useCallback(async () => {
    setLoading(true);
    try {
      const [cfg, logs] = await Promise.all([
        parkingApi.getNotificationConfig(),
        parkingApi.getNotificationHistory(),
      ]);
      setConfig(cfg);
      setRecipientsText((cfg.email.recipients ?? []).join(', '));
      setSmtpPasswordDraft('');
      setHistory(logs);
    } catch (err) {
      setToast({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to load alert settings.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAlertsData();
  }, [loadAlertsData]);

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
      setToast({ kind: 'success', text: 'Alert settings saved successfully.' });
    } catch (err) {
      setToast({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to save alert settings.',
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

      const summary =
        results.length === 0
          ? 'No alert channels executed.'
          : results.map((r) => `${r.channel}: ${r.status}`).join(' · ');
      const anyFailed = results.some((r) => r.status === 'failed');
      setToast({
        kind: anyFailed ? 'error' : 'success',
        text: `Test alert completed (${summary}).`,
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

  if (loading) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500 shadow-sm">
        Loading alert settings and delivery history…
      </div>
    );
  }

  return (
    <div className="space-y-6">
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

      <form onSubmit={handleSave} className="space-y-6">
        {/* Trigger Rules */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div className="flex items-center gap-3">
              <span className="rounded-xl bg-rewe-navy p-2 text-rewe-lime">
                <Bell className="h-4 w-4" />
              </span>
              <div>
                <h2 className="text-base font-semibold text-rewe-midnight">
                  Garage-Full Trigger Rules
                </h2>
                <p className="text-xs text-slate-500">
                  Automatically alert you / your team when REWE parking reaches 0 available spots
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
                <div className="text-slate-500">Trigger when free spots hit 0</div>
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
                <div className="text-slate-500">Send recovery alert when spots free up</div>
              </div>
            </label>

            <div className="rounded-xl border border-slate-200 bg-rewe-surface p-3.5">
              <label htmlFor="alert-cooldown" className="block text-xs font-semibold text-rewe-midnight">
                Cooldown (minutes)
              </label>
              <input
                id="alert-cooldown"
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
                className="mt-1.5 w-28 rounded-xl border border-slate-300 bg-white px-2.5 py-1 font-mono text-sm font-semibold text-rewe-midnight focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
              />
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
                <label htmlFor="teams-webhook" className="mb-1 block text-xs font-semibold text-slate-700">
                  Teams Webhook URL
                </label>
                <input
                  id="teams-webhook"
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
                  Supports Teams Workflows &amp; Incoming Webhook URLs. Leave blank to test in dry-run mode.
                </p>
              </div>

              <button
                type="button"
                disabled={testingChannel !== null || saving}
                onClick={() => handleTest('teams')}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-rewe-navy transition hover:bg-rewe-ice/50 disabled:opacity-60"
              >
                <Send className="h-3.5 w-3.5" />
                {testingChannel === 'teams' ? 'Testing Teams…' : 'Test Teams'}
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
                <label htmlFor="email-recipients" className="mb-1 block text-xs font-semibold text-slate-700">
                  Recipients (comma-separated)
                </label>
                <input
                  id="email-recipients"
                  type="text"
                  value={recipientsText}
                  onChange={(e) => setRecipientsText(e.target.value)}
                  placeholder="youssef.ayad@rewe-group.com, reception@rewe-group.com"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs text-rewe-midnight focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label htmlFor="smtp-host" className="mb-1 block text-xs font-semibold text-slate-700">
                    SMTP Host
                  </label>
                  <input
                    id="smtp-host"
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
                  <label htmlFor="smtp-port" className="mb-1 block text-xs font-semibold text-slate-700">
                    Port
                  </label>
                  <input
                    id="smtp-port"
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
                  <label htmlFor="smtp-user" className="mb-1 block text-xs font-semibold text-slate-700">
                    SMTP Username
                  </label>
                  <input
                    id="smtp-user"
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
                  <label htmlFor="smtp-pass" className="mb-1 block text-xs font-semibold text-slate-700">
                    SMTP Password
                  </label>
                  <input
                    id="smtp-pass"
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
                  <label htmlFor="smtp-from" className="mb-1 block text-xs font-semibold text-slate-700">
                    From Address
                  </label>
                  <input
                    id="smtp-from"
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

        {/* Save / Test All Actions */}
        <div className="flex flex-wrap items-center justify-end gap-3">
          <button
            type="button"
            disabled={testingChannel !== null || saving}
            onClick={() => handleTest('all')}
            className="inline-flex items-center gap-2 rounded-full border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-rewe-navy shadow-sm transition hover:bg-rewe-ice/60 disabled:opacity-60"
          >
            <Send className="h-4 w-4 text-rewe-navy" />
            {testingChannel === 'all' ? 'Sending Test Alert…' : 'Send Test Full-Garage Alert'}
          </button>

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

      {/* Alert History Table */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-rewe-midnight">
              Alert Delivery History ({history.length})
            </h2>
            <p className="text-xs text-slate-500">
              Recent garage-full, recovery, and manual test notifications
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadAlertsData()}
            className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-semibold text-rewe-navy hover:bg-rewe-ice/50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>

        {history.length === 0 ? (
          <div className="px-6 py-10 text-center text-sm text-slate-500">
            No alerts have been sent yet.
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
