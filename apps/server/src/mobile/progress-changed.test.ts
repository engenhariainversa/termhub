import { afterEach, describe, expect, it, vi } from 'vitest';
import { progressChangedCoalescer } from './ws.js';

describe('progress_changed coalescer (TER-1233)', () => {
  afterEach(() => vi.useRealTimers());

  it('sends one frame per project per window, however many changes came in', () => {
    vi.useFakeTimers();
    const sent: unknown[] = [];
    const c = progressChangedCoalescer((f) => sent.push(f), 1000);
    c.add('p1');
    c.add('p1');
    c.add('p2');
    c.add('p1');
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(1000);
    expect(sent).toEqual([
      { type: 'progress_changed', project_id: 'p1' },
      { type: 'progress_changed', project_id: 'p2' },
    ]);
    c.add('p1');
    vi.advanceTimersByTime(1000);
    expect(sent).toHaveLength(3);
  });

  it('drops what was pending once stopped (the socket closed)', () => {
    vi.useFakeTimers();
    const sent: unknown[] = [];
    const c = progressChangedCoalescer((f) => sent.push(f), 1000);
    c.add('p1');
    c.stop();
    vi.advanceTimersByTime(5000);
    expect(sent).toEqual([]);
  });
});
