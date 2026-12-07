import { dayLabel } from '../../lib/chat-day';

/**
 * The line where the day changes in the thread (TER-1267): "Hoje", "Ontem" or a short date, centred
 * between two hairlines. A separator, not a list item: a screen reader reads it as the break it is.
 */
export function ChatDayLine({ at }: { at: string }) {
  return (
    <li role="separator" className="flex items-center gap-3 text-[11px] text-fg-dim">
      <span aria-hidden className="h-px flex-1 bg-line" />
      <time dateTime={at}>{dayLabel(at)}</time>
      <span aria-hidden className="h-px flex-1 bg-line" />
    </li>
  );
}
