import { describe, expect, it } from 'vitest';
import { CHAPTERS, PATHS, parseStoryParams, storySearch } from './path';

describe('parseStoryParams', () => {
  it('reads the profile, the agent and the team size', () => {
    expect(parseStoryParams('?perfil=empresa&time=11-50')).toEqual({ path: 'empresa', agent: null, team: '11-50' });
    expect(parseStoryParams('?perfil=individual&agente=codex')).toEqual({ path: 'individual', agent: 'codex', team: null });
  });

  it('falls back to no answer on missing or unknown values', () => {
    expect(parseStoryParams('')).toEqual({ path: null, agent: null, team: null });
    expect(parseStoryParams('?perfil=bogus&agente=vim&time=7')).toEqual({ path: null, agent: null, team: null });
  });

  it('accepts "tudo" as an explicit answer', () => {
    expect(parseStoryParams('?perfil=tudo').path).toBe('tudo');
  });
});

describe('storySearch', () => {
  it('keeps lang and other params, sets and clears the story ones', () => {
    expect(storySearch('?lang=en&utm=x', { path: 'empresa' })).toBe('?lang=en&utm=x&perfil=empresa');
    expect(storySearch('?lang=en&perfil=empresa&time=1-10', { path: 'individual', team: null })).toBe('?lang=en&perfil=individual');
    expect(storySearch('?perfil=individual', { agent: 'gemini' })).toBe('?perfil=individual&agente=gemini');
    expect(storySearch('?perfil=individual', { path: null })).toBe('');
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
