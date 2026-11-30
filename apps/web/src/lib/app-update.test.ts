import { beforeEach, describe, expect, it, vi } from 'vitest';
import { checkForAppUpdate, entryScriptOf, resetAppUpdateForTests } from './app-update';

const html = (hash: string) => `<!doctype html><html><head><script type="module" crossorigin src="/assets/index-${hash}.js"></script></head></html>`;

describe('app update check', () => {
  beforeEach(() => resetAppUpdateForTests());

  it("reads a document's entry script", () => {
    expect(entryScriptOf(html('RUVLalJc'))).toBe('/assets/index-RUVLalJc.js');
    expect(entryScriptOf('<html></html>')).toBeNull();
  });

  it('stays quiet while the live build is the one this tab runs', async () => {
    expect(await checkForAppUpdate('/assets/index-RUVLalJc.js', async () => html('RUVLalJc'))).toBe(false);
  });

  it('flags a deploy that changed the entry script', async () => {
    expect(await checkForAppUpdate('/assets/index-DD2wUxKr.js', async () => html('RUVLalJc'))).toBe(true);
  });

  it('changes nothing when the live document cannot be read', async () => {
    expect(await checkForAppUpdate('/assets/index-DD2wUxKr.js', () => Promise.reject(new Error('offline')))).toBe(false);
  });

  it('never asks in dev, where no hashed entry script was loaded', async () => {
    const fetchHtml = vi.fn(async () => html('RUVLalJc'));
    expect(await checkForAppUpdate(null, fetchHtml)).toBe(false);
    expect(fetchHtml).not.toHaveBeenCalled();
  });
});
