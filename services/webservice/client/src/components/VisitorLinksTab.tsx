import { useState, type FormEvent } from 'react';
import {
  Ban,
  Check,
  Copy,
  ExternalLink,
  Link2,
  MessageSquareText,
  Sparkles,
} from 'lucide-react';
import type { CreateInviteInput, InviteStatus, VisitorInvite } from '../types/parking';
import {
  addDaysToIsoDate,
  buildAbsoluteInviteUrl,
  buildVisitorShareMessage,
  formatDateTime,
  formatShortDate,
  getTodayIsoDate,
} from '../utils/format';

interface VisitorLinksTabProps {
  invites: VisitorInvite[];
  onCreateInvite: (input: CreateInviteInput) => Promise<VisitorInvite>;
  onRevokeInvite: (token: string) => Promise<void>;
}

const DURATION_PRESETS = [1, 2, 3, 5, 7, 14];

function statusBadge(status: InviteStatus) {
  switch (status) {
    case 'pending':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'redeemed':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'expired':
      return 'bg-slate-100 text-slate-600 border-slate-200';
    case 'revoked':
      return 'bg-red-50 text-red-700 border-red-200';
  }
}

export function VisitorLinksTab({
  invites,
  onCreateInvite,
  onRevokeInvite,
}: VisitorLinksTabProps) {
  const [hostName, setHostName] = useState('Youssef Ayad');
  const [startDate, setStartDate] = useState(getTodayIsoDate());
  const [durationDays, setDurationDays] = useState(3);
  const [visitorName, setVisitorName] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [latestInvite, setLatestInvite] = useState<VisitorInvite | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revokingToken, setRevokingToken] = useState<string | null>(null);

  const previewEndDate = addDaysToIsoDate(startDate, Math.max(0, durationDays - 1));

  const copyToClipboard = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 2000);
    } catch {
      // Fallback ignored if clipboard permission unavailable
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!hostName.trim()) {
      setError('Host / Titular name is required.');
      return;
    }
    setSubmitting(true);
    try {
      const created = await onCreateInvite({
        hostName: hostName.trim(),
        startDate,
        durationDays: Math.max(1, Math.min(14, durationDays)),
        visitorName: visitorName.trim() || undefined,
        notes: notes.trim() || undefined,
      });
      setLatestInvite(created);
      setVisitorName('');
      setNotes('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create visitor link.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevoke = async (token: string) => {
    setRevokingToken(token);
    try {
      await onRevokeInvite(token);
      if (latestInvite?.token === token) {
        setLatestInvite((curr) => (curr ? { ...curr, status: 'revoked' } : null));
      }
    } finally {
      setRevokingToken(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Generator Form */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm lg:col-span-7">
          <div className="mb-5 flex items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Generate Visitor Parking Link
              </h2>
              <p className="text-xs text-slate-500">
                Send a self-service link so your visitor can enter their license plate(s) for{' '}
                <span className="font-medium text-slate-700">x</span> days without Equinsa login.
              </p>
            </div>
            <span className="rounded-xl bg-rewe-ice p-2 text-rewe-navy">
              <Link2 className="h-4 w-4" />
            </span>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="invite-host"
                  className="mb-1 block text-xs font-semibold text-slate-700"
                >
                  Host / Titular *
                </label>
                <input
                  id="invite-host"
                  type="text"
                  required
                  value={hostName}
                  onChange={(e) => setHostName(e.target.value)}
                  placeholder="Youssef Ayad"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-rewe-midnight focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
                />
              </div>

              <div>
                <label
                  htmlFor="invite-visitor"
                  className="mb-1 block text-xs font-semibold text-slate-700"
                >
                  Visitor Name <span className="font-normal text-slate-400">(optional)</span>
                </label>
                <input
                  id="invite-visitor"
                  type="text"
                  value={visitorName}
                  onChange={(e) => setVisitorName(e.target.value)}
                  placeholder="e.g. Laura Martínez"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-rewe-midnight focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="invite-start"
                  className="mb-1 block text-xs font-semibold text-slate-700"
                >
                  Start Date *
                </label>
                <input
                  id="invite-start"
                  type="date"
                  required
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-rewe-midnight focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
                />
              </div>

              <div>
                <label
                  htmlFor="invite-days"
                  className="mb-1 block text-xs font-semibold text-slate-700"
                >
                  Duration (1–14 days) *
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="invite-days"
                    type="number"
                    min={1}
                    max={14}
                    required
                    value={durationDays}
                    onChange={(e) =>
                      setDurationDays(Math.max(1, Math.min(14, Number(e.target.value) || 1)))
                    }
                    className="w-20 rounded-xl border border-slate-300 px-3 py-2 font-mono text-sm font-semibold text-rewe-midnight focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
                  />
                  <div className="flex flex-wrap gap-1">
                    {DURATION_PRESETS.map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setDurationDays(d)}
                        className={`rounded-full border px-2.5 py-1 text-xs font-semibold transition ${
                          durationDays === d
                            ? 'border-rewe-navy bg-rewe-navy text-rewe-lime'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-rewe-ice/50'
                        }`}
                      >
                        {d}d
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-rewe-iceBorder bg-rewe-ice/60 px-3.5 py-2.5 text-xs text-rewe-navy">
              Valid parking window:{' '}
              <span className="font-semibold">
                {formatShortDate(startDate)} → {formatShortDate(previewEndDate)}
              </span>{' '}
              ({durationDays} {durationDays === 1 ? 'day' : 'days'})
            </div>

            <div>
              <label
                htmlFor="invite-notes"
                className="mb-1 block text-xs font-semibold text-slate-700"
              >
                Notes / Visit Reason <span className="font-normal text-slate-400">(optional)</span>
              </label>
              <input
                id="invite-notes"
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g. Architecture workshop · Building I+D6"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-rewe-midnight focus:border-rewe-navy focus:outline-none focus:ring-2 focus:ring-rewe-navy/20"
              />
            </div>

            {error && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-rewe-navy px-5 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-rewe-navyLight disabled:opacity-60"
            >
              <Sparkles className="h-4 w-4 text-rewe-lime" />
              {submitting ? 'Generating Link…' : 'Generate Visitor Link'}
            </button>
          </form>
        </section>

        {/* Generated Link Card */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm lg:col-span-5">
          <h3 className="text-base font-semibold text-slate-900">Shareable Visitor Link</h3>
          <p className="mt-0.5 text-xs text-slate-500">
            Copy the direct link or a ready-to-send WhatsApp/email invitation.
          </p>

          {latestInvite ? (
            <div className="mt-4 space-y-4">
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-emerald-800">
                    Link Ready
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold capitalize ${statusBadge(
                      latestInvite.status
                    )}`}
                  >
                    {latestInvite.status}
                  </span>
                </div>
                <p className="mt-2 break-all rounded-lg border border-emerald-200 bg-white px-3 py-2 font-mono text-xs text-slate-800">
                  {buildAbsoluteInviteUrl(latestInvite)}
                </p>
                <p className="mt-2 text-xs text-emerald-900">
                  Window: {formatShortDate(latestInvite.startDate)} –{' '}
                  {formatShortDate(latestInvite.endDate)} ({latestInvite.durationDays}{' '}
                  {latestInvite.durationDays === 1 ? 'day' : 'days'})
                </p>
              </div>

              <div className="grid gap-2">
                <button
                  type="button"
                  onClick={() =>
                    copyToClipboard(buildAbsoluteInviteUrl(latestInvite), 'latest-link')
                  }
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 transition hover:bg-slate-50"
                >
                  {copiedId === 'latest-link' ? (
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copiedId === 'latest-link' ? 'Link Copied!' : 'Copy Link'}
                </button>

                <button
                  type="button"
                  onClick={() =>
                    copyToClipboard(buildVisitorShareMessage(latestInvite), 'latest-msg')
                  }
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 transition hover:bg-slate-50"
                >
                  {copiedId === 'latest-msg' ? (
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <MessageSquareText className="h-3.5 w-3.5" />
                  )}
                  {copiedId === 'latest-msg'
                    ? 'Message Copied!'
                    : 'Copy WhatsApp / Email Message'}
                </button>

                <a
                  href={`/visit/${latestInvite.token}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white transition hover:bg-slate-800"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Open Visitor Page
                </a>
              </div>
            </div>
          ) : (
            <div className="mt-6 flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-10 text-center">
              <Link2 className="h-8 w-8 text-slate-300" />
              <p className="mt-2 text-sm font-medium text-slate-600">No link generated yet</p>
              <p className="mt-1 text-xs text-slate-400">
                Fill out the form on the left to generate a visitor reservation URL.
              </p>
            </div>
          )}
        </section>
      </div>

      {/* Generated Links Table */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Generated Visitor Links ({invites.length})
            </h2>
            <p className="text-xs text-slate-500">
              Track pending, redeemed, expired, and revoked self-service visitor passes.
            </p>
          </div>
        </div>

        {invites.length === 0 ? (
          <div className="px-6 py-10 text-center text-sm text-slate-500">
            No visitor links have been created yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-6 py-3">Status</th>
                  <th className="px-6 py-3">Host / Visitor</th>
                  <th className="px-6 py-3">Valid Window</th>
                  <th className="px-6 py-3">Localizador</th>
                  <th className="px-6 py-3">Created</th>
                  <th className="px-6 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {invites.map((inv) => {
                  const url = buildAbsoluteInviteUrl(inv);
                  return (
                    <tr key={inv.token} className="hover:bg-slate-50/70">
                      <td className="whitespace-nowrap px-6 py-3.5">
                        <span
                          className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold capitalize ${statusBadge(
                            inv.status
                          )}`}
                        >
                          {inv.status}
                        </span>
                      </td>
                      <td className="px-6 py-3.5">
                        <div className="font-medium text-slate-900">
                          {inv.visitorName || <span className="text-slate-400">Open visitor</span>}
                        </div>
                        <div className="text-xs text-slate-500">Host: {inv.hostName}</div>
                        {inv.notes && (
                          <div className="mt-0.5 text-xs text-slate-400">{inv.notes}</div>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-6 py-3.5 text-xs text-slate-700">
                        <div className="font-medium">
                          {formatShortDate(inv.startDate)} → {formatShortDate(inv.endDate)}
                        </div>
                        <div className="text-slate-500">
                          {inv.durationDays} {inv.durationDays === 1 ? 'day' : 'days'}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-6 py-3.5">
                        {inv.localizador ? (
                          <span className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-mono text-xs font-bold text-emerald-800">
                            {inv.localizador}
                          </span>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-6 py-3.5 text-xs text-slate-500">
                        {formatDateTime(inv.createdAt)}
                      </td>
                      <td className="whitespace-nowrap px-6 py-3.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => copyToClipboard(url, inv.token)}
                            title="Copy invite URL"
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            {copiedId === inv.token ? (
                              <Check className="h-3.5 w-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            {copiedId === inv.token ? 'Copied' : 'Copy'}
                          </button>

                          <a
                            href={`/visit/${inv.token}`}
                            target="_blank"
                            rel="noreferrer"
                            title="Open visitor page"
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                            Open
                          </a>

                          {inv.status === 'pending' && (
                            <button
                              type="button"
                              disabled={revokingToken === inv.token}
                              onClick={() => handleRevoke(inv.token)}
                              className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-100 disabled:opacity-50"
                            >
                              <Ban className="h-3.5 w-3.5" />
                              Revoke
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
