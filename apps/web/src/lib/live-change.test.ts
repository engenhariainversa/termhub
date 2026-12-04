import { describe, expect, it } from 'vitest';
import { liveProjectOf } from './live-change';

describe('liveProjectOf (TER-1233)', () => {
  it('names the project of tab, board and automation frames', () => {
    expect(liveProjectOf({ type: 'tab', project_id: 'p1' })).toBe('p1');
    expect(liveProjectOf({ type: 'tab_upsert', tab: { project_id: 'p2' } })).toBe('p2');
    expect(liveProjectOf({ type: 'tab_removed', project_id: 'p3' })).toBe('p3');
    expect(liveProjectOf({ type: 'board', project_id: 'p4' })).toBe('p4');
    expect(liveProjectOf({ type: 'automation', event: { project_id: 'p5' } })).toBe('p5');
  });

  it('ignores anything else', () => {
    expect(liveProjectOf({ type: 'pong' })).toBeUndefined();
    expect(liveProjectOf({})).toBeUndefined();
  });
});
