import type { VisitorInvite } from '../types/parking';

export function normalizePlate(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 12);
}

export function getTodayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getDefaultStartDateTimeLocal(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}T08:00`;
}

export function getDefaultEndDateTimeLocal(daysOffset = 0): string {
  const target = new Date();
  target.setDate(target.getDate() + daysOffset);
  const y = target.getFullYear();
  const m = String(target.getMonth() + 1).padStart(2, '0');
  const d = String(target.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}T20:00`;
}

export function addDaysToIsoDate(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!y || !m || !d) return isoDate;
  const date = new Date(y, m - 1, d);
  date.setDate(date.getDate() + days);
  const yy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function formatShortDate(value: string | null | undefined): string {
  if (!value) return '—';
  // Handle YYYY-MM-DD directly to avoid timezone off-by-one shifts
  const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (dateOnlyMatch) {
    const [, y, m, d] = dateOnlyMatch;
    const dt = new Date(Number(y), Number(m) - 1, Number(d));
    return dt.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  }
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return value;
  return dt.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return value;
  return dt.toLocaleString('en-GB', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatRelativeTime(isoString: string | null | undefined): string {
  if (!isoString) return 'never';
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return isoString;
  const diffSec = Math.max(0, Math.floor((Date.now() - dt.getTime()) / 1000));
  if (diffSec < 10) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return formatDateTime(isoString);
}

export function buildAbsoluteInviteUrl(invite: Pick<VisitorInvite, 'token' | 'inviteUrl'>): string {
  const origin = window.location.origin;
  if (invite.inviteUrl && invite.inviteUrl.startsWith('http')) {
    return invite.inviteUrl;
  }
  const path = invite.inviteUrl?.startsWith('/')
    ? invite.inviteUrl
    : `/visit/${invite.token}`;
  return `${origin}${path}`;
}

export function buildVisitorShareMessage(invite: VisitorInvite): string {
  const url = buildAbsoluteInviteUrl(invite);
  const greeting = invite.visitorName ? `Hi ${invite.visitorName},` : 'Hello,';
  const dayLabel = invite.durationDays === 1 ? '1 day' : `${invite.durationDays} days`;
  const notesLine = invite.notes ? `\nNote: ${invite.notes}` : '';

  return [
    greeting,
    '',
    `You have been invited to reserve a REWE visitor parking spot at Málaga TechPark (PTA) by ${invite.hostName}.`,
    `Valid window: ${formatShortDate(invite.startDate)} to ${formatShortDate(invite.endDate)} (${dayLabel}).${notesLine}`,
    '',
    `Please enter your vehicle license plate(s) here to receive your barrier access Localizador:`,
    url,
  ].join('\n');
}
