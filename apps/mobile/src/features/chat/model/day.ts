import { t } from '@/i18n';
import { formatDate, formatTime } from '@/i18n/format';

/**
 * The chat's clock (TER-1267): each message's time and a line with the day where the day changes, on
 * the reader's own clock (the phone's time zone) and in the language on screen. Ported from
 * `apps/web/src/lib/chat-day.ts`, so both read the same.
 */

const valid = (d: Date) => !Number.isNaN(d.getTime());

/** The calendar day `iso` falls on, on this device's clock ("2026-12-07"); null for a missing or broken date. */
export function dayKey(iso: string): string | null {
  const d = new Date(iso);
  if (!iso || !valid(d)) return null;
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/** "Hoje", "Ontem", "5 de dez." (with the year when it is not this year's). */
export function dayLabel(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  const key = dayKey(iso);
  if (key === dayKey(now.toISOString())) return t('Hoje');
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12);
  if (key === dayKey(yesterday.toISOString())) return t('Ontem');
  return formatDate(d, d.getFullYear() === now.getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
}

/** "14:05" for a message's line; empty for a row with no usable date. */
export function messageTime(iso: string): string {
  const d = new Date(iso);
  return iso && valid(d) ? formatTime(d) : '';
}

/**
 * The entries a day line goes above: the first one of the thread and each one on another day than the
 * entry before it, by index into `ats` (oldest first). An entry with no usable date never starts a day.
 */
export function dayStarts(ats: readonly string[]): Set<number> {
  const out = new Set<number>();
  let last: string | null = null;
  ats.forEach((at, i) => {
    const key = dayKey(at);
    if (key === null) return;
    if (key !== last) out.add(i);
    last = key;
  });
  return out;
}
