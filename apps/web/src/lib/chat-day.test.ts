import { describe, expect, it } from 'vitest';
import { dayKey, dayLabel, dayStarts, messageTime } from './chat-day';

// Built on the local clock, so the tests hold in any time zone the runner is in.
const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).toISOString();
const NOW = new Date(2026, 11, 7, 15, 30);

describe('dayLabel', () => {
  it('says Hoje and Ontem, then a short date, with the year only for another year', () => {
    expect(dayLabel(at(2026, 12, 7, 0, 1), NOW)).toBe('Hoje');
    expect(dayLabel(at(2026, 12, 6, 23, 59), NOW)).toBe('Ontem');
    expect(dayLabel(at(2026, 12, 5), NOW)).toBe('5 de dez.');
    expect(dayLabel(at(2025, 12, 5), NOW)).toBe('5 de dez. de 2025');
  });

  it('knows yesterday across a month boundary', () => {
    expect(dayLabel(at(2026, 11, 30), new Date(2026, 11, 1, 9))).toBe('Ontem');
  });
});

describe('messageTime', () => {
  it('shows hours and minutes, and nothing for a row with no date', () => {
    expect(messageTime(at(2026, 12, 7, 9, 5))).toBe('09:05');
    expect(messageTime('')).toBe('');
    expect(messageTime('not a date')).toBe('');
  });
});

describe('dayStarts', () => {
  it('marks the first entry and each one on another day, skipping rows with no date', () => {
    const ats = [at(2026, 12, 5, 10), at(2026, 12, 5, 23), '', at(2026, 12, 6, 1), at(2026, 12, 7, 8), at(2026, 12, 7, 9)];
    expect([...dayStarts(ats)]).toEqual([0, 3, 4]);
    expect(dayStarts([]).size).toBe(0);
  });

  it('keys a day on the local clock', () => {
    expect(dayKey(at(2026, 12, 7, 0, 0))).toBe(dayKey(at(2026, 12, 7, 23, 59)));
    expect(dayKey('')).toBeNull();
  });
});
