import { describe, expect, it } from 'vitest';
import { LANGS } from '../i18n';
import { STORY_COPY } from './copy';
import { CHAPTERS } from './path';

/** Every leaf string of a value, with its path, so two languages can be compared shape by shape. */
function leaves(value: unknown, path = ''): [string, unknown][] {
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([k, v]) => leaves(v, path ? `${path}.${k}` : k));
  }
  return [[path, value]];
}

describe('STORY_COPY', () => {
  it('has a title and a lead for every chapter in every language', () => {
    for (const lang of LANGS) {
      for (const id of CHAPTERS) {
        const c = STORY_COPY[lang].chapters[id];
        expect(c?.title, `${lang} ${id}`).toBeTruthy();
        expect(c?.lead, `${lang} ${id}`).toBeTruthy();
      }
    }
  });

  it('has the same shape and no empty string in en and es as in pt', () => {
    const shape = leaves(STORY_COPY.pt).map(([p]) => p);
    for (const lang of ['en', 'es'] as const) {
      const entries = leaves(STORY_COPY[lang]);
      expect(entries.map(([p]) => p)).toEqual(shape);
      for (const [p, v] of entries) if (typeof v === 'string') expect(v, `${lang} ${p}`).not.toBe('');
    }
  });
});
