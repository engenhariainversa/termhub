import { describe, expect, it } from 'vitest';
import { englishHash, englishSearch } from '../legacy-urls';
import { CHAPTERS, PATHS, chapterAnchor, parseStoryParams, storySearch } from './path';

describe('parseStoryParams', () => {
  it('reads the profile, the agent and the team size from the English params', () => {
    expect(parseStoryParams('?profile=company&team=11-50')).toEqual({ path: 'empresa', agent: null, team: '11-50' });
    expect(parseStoryParams('?profile=individual&agent=codex')).toEqual({ path: 'individual', agent: 'codex', team: null });
    expect(parseStoryParams('?profile=all&agent=other').path).toBe('tudo');
    expect(parseStoryParams('?agent=other').agent).toBe('outro');
  });

  it('still reads the Portuguese params of the first release', () => {
    expect(parseStoryParams('?perfil=empresa&time=11-50')).toEqual({ path: 'empresa', agent: null, team: '11-50' });
    expect(parseStoryParams('?perfil=individual&agente=codex')).toEqual({ path: 'individual', agent: 'codex', team: null });
    expect(parseStoryParams('?perfil=tudo&agente=outro')).toEqual({ path: 'tudo', agent: 'outro', team: null });
  });

  it('falls back to no answer on missing or unknown values', () => {
    expect(parseStoryParams('')).toEqual({ path: null, agent: null, team: null });
    expect(parseStoryParams('?profile=bogus&agent=vim&team=7')).toEqual({ path: null, agent: null, team: null });
  });
});

describe('storySearch', () => {
  it('keeps lang and other params, sets and clears the story ones in English', () => {
    expect(storySearch('?lang=en&utm=x', { path: 'empresa' })).toBe('?lang=en&utm=x&profile=company');
    expect(storySearch('?lang=en&profile=company&team=1-10', { path: 'individual', team: null })).toBe('?lang=en&profile=individual');
    expect(storySearch('?profile=individual', { agent: 'gemini' })).toBe('?profile=individual&agent=gemini');
    expect(storySearch('?profile=individual', { path: null })).toBe('');
  });

  it('rewrites the Portuguese params of the first release', () => {
    expect(storySearch('?lang=en&perfil=empresa&time=11-50', {})).toBe('?lang=en&profile=company&team=11-50');
    expect(storySearch('?perfil=individual&agente=outro', {})).toBe('?profile=individual&agent=other');
    expect(storySearch('?perfil=tudo', { path: 'empresa' })).toBe('?profile=company');
  });
});

describe('englishHash', () => {
  it('maps the Portuguese anchors to the English ones', () => {
    expect(englishHash('#contato')).toBe('#contact');
    expect(englishHash('#historia')).toBe('#story');
    expect(englishHash('#capitulo-fluxo')).toBe('#chapter-flow');
    expect(englishHash('#capitulo-dia-a-dia')).toBe('#chapter-day-to-day');
    expect(englishHash('#contact')).toBeNull();
    expect(englishHash('')).toBeNull();
  });

  it('gives every chapter its own English anchor', () => {
    const anchors = CHAPTERS.map(chapterAnchor);
    expect(new Set(anchors).size).toBe(CHAPTERS.length);
    for (const a of anchors) expect(a).toMatch(/^chapter-[a-z-]+$/);
  });
});

describe('PATHS', () => {
  it('lists only known chapters, each once', () => {
    for (const ids of Object.values(PATHS)) {
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of ids) expect(CHAPTERS).toContain(id);
    }
  });

  it('ends the default story with the teams chapter right before the individual ending', () => {
    expect(PATHS.tudo.slice(-2)).toEqual(['times', 'fim-individual']);
    expect(PATHS.individual.at(-1)).toBe('fim-individual');
    expect(PATHS.empresa.at(-1)).toBe('fim-empresa');
  });
});

describe('englishSearch', () => {
  it('renames the Portuguese params of /enterprise/ and leaves other pages alone', () => {
    expect(englishSearch('/enterprise/', '?time=11-50&lang=en')).toBe('?lang=en&team=11-50');
    expect(englishSearch('/enterprise/', '?team=1-10&time=11-50')).toBe('?team=1-10');
    expect(englishSearch('/enterprise/', '')).toBe('');
    expect(englishSearch('/security/', '?time=1')).toBe('?time=1');
  });
});
