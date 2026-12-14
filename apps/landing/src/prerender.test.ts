import { describe, expect, it } from 'vitest';
import { STORY_COPY } from './story/copy';
import { PATHS, chapterAnchor } from './story/path';
import { render } from './prerender';

describe('prerender', () => {
  it('holds every chapter of the default story, the FAQ and the opening question, in pt', () => {
    const html = render();
    const copy = STORY_COPY.pt;
    expect(html).toContain(copy.opening.question);
    for (const id of PATHS.tudo) expect(html, id).toContain(`id="${chapterAnchor(id)}"`);
    for (const id of PATHS.tudo) expect(html, id).toContain(copy.chapters[id].title.replace(/'/g, '&#x27;'));
    expect(html).toContain('id="faq"');
    expect(html).toContain('id="compare"');
    // the old anchors still land somewhere
    for (const a of ['recursos', 'agentes', 'como-funciona', 'cloud']) expect(html, a).toContain(`id="${a}"`);
  });
});
