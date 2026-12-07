// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatTurn } from './ChatTurn';
import type { ChatMessage } from '../../lib/types';

// Counted, not stubbed away for convenience: what this file pins is how often the answer is parsed
// and sanitised, which is invisible through the rendered output.
const renderMarkdown = vi.hoisted(() => vi.fn((text: string) => `<p>${text}</p>`));
vi.mock('../../lib/markdown', () => ({ renderMarkdown }));

// Spied, not replaced: the code-block tests below need the real decoration. What the spy is for is
// counting the calls, since an answer with no fence must not be parsed a second time at all.
const decorateCodeBlocks = vi.hoisted(() => vi.fn());
vi.mock('../../lib/code-blocks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/code-blocks')>();
  return { ...actual, decorateCodeBlocks: decorateCodeBlocks.mockImplementation(actual.decorateCodeBlocks) };
});

// The file name and Blob are `code-download.test.ts`'s; here only what reaches the download is checked.
const downloadText = vi.hoisted(() => vi.fn(() => true));
vi.mock('../../lib/code-download', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/code-download')>();
  return { ...actual, downloadText };
});

const appNavigate = vi.hoisted(() => vi.fn());
vi.mock('../../lib/app-navigate', () => ({ appNavigate }));

function answer(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return { id: 'm1', conversation_id: 'c1', role: 'assistant', text: 'feito', error_code: null, created_at: '2026-09-21T00:00:00.000Z', ...overrides };
}

beforeEach(() => {
  renderMarkdown.mockClear();
  decorateCodeBlocks.mockClear();
});

afterEach(() => {
  cleanup();
});

describe('ChatTurn', () => {
  it('an answer carrying a file a machine shared shows it under the text (TER-1086)', () => {
    const file = { id: 'f1', name: 'post-1.png', mime: 'image/png', kind: 'image' as const, bytes: 10, status: 'ready' as const, error_code: null, meta: null, created_at: '' };
    render(
      <ol>
        <ChatTurn message={answer({ text: 'Arquivo de hulk: post-1.png', attachments: [file] })} waiting={false} failed={false} />
      </ol>,
    );
    expect(screen.getByRole('button', { name: 'Abrir imagem post-1.png' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Baixar post-1.png' })).toBeTruthy();
  });

  it('renders the answer through the markdown-only path, not the notes one', () => {
    render(
      <ol>
        <ChatTurn message={answer()} waiting={false} failed={false} />
      </ol>,
    );

    expect(renderMarkdown).toHaveBeenCalledWith('feito', { markdownOnly: true });
  });

  it('does not re-parse the answer when the thread re-renders with the same props', () => {
    const message = answer();
    // A fresh element every time, deliberately: passing the very same element object back would
    // make React bail out on element identity alone and prove nothing about this component.
    const turn = () => (
      <ol>
        <ChatTurn message={message} waiting={false} failed={false} />
      </ol>
    );
    const { rerender } = render(turn());
    rerender(turn());
    rerender(turn());

    // A streamed answer re-renders the whole thread on every delta; parsing every row again each
    // time cost about 1 ms per message.
    expect(renderMarkdown).toHaveBeenCalledTimes(1);
  });

  it('does not run its own body again for unchanged props', () => {
    // `memo` is what stops the re-render entirely, and the parse count alone cannot see that (the
    // inner `useMemo` would hide it), so the render body is observed directly: `role` is read on
    // every pass through it.
    let reads = 0;
    const base = answer();
    const message = {
      ...base,
      get role() {
        reads += 1;
        return base.role;
      },
    } as ChatMessage;
    // Fresh elements with equal prop values: `memo`'s own shallow comparison is what must stop the
    // second pass, not React's element-identity bailout.
    const turn = () => (
      <ol>
        <ChatTurn message={message} waiting={false} failed={false} />
      </ol>
    );
    const { rerender } = render(turn());
    const afterFirst = reads;
    expect(afterFirst).toBeGreaterThan(0);

    rerender(turn());

    expect(reads).toBe(afterFirst);
  });

  it('does not re-parse an unchanged answer when only its tool list is a fresh array', () => {
    // `ChatPage` rebuilds `live.actions` on every event, so a row that saw a tool call gets a new
    // array identity on every delta and `memo` cannot bail out: the parse must still be cached.
    const message = answer();
    const { rerender } = render(
      <ol>
        <ChatTurn message={message} tools={[{ tool: 'Bash' }]} waiting={false} failed={false} />
      </ol>,
    );
    rerender(
      <ol>
        <ChatTurn message={message} tools={[{ tool: 'Bash' }]} waiting={false} failed={false} />
      </ol>,
    );

    expect(renderMarkdown).toHaveBeenCalledTimes(1);
  });

  it('parses again when the streamed body actually grows', () => {
    const message = answer({ text: '' });
    const { rerender } = render(
      <ol>
        <ChatTurn message={message} streaming="par" waiting={false} failed={false} />
      </ol>,
    );
    rerender(
      <ol>
        <ChatTurn message={message} streaming="parcial" waiting={false} failed={false} />
      </ol>,
    );

    expect(renderMarkdown.mock.calls.map((c) => c[0])).toEqual(['par', 'parcial']);
  });

  it('re-parses only the tail of a streaming answer: the settled paragraphs are parsed once', () => {
    const message = answer({ text: '' });
    const { rerender } = render(
      <ol>
        <ChatTurn message={message} streaming={'primeiro\n\nseg'} waiting={false} failed={false} />
      </ol>,
    );
    rerender(
      <ol>
        <ChatTurn message={message} streaming={'primeiro\n\nsegundo'} waiting={false} failed={false} />
      </ol>,
    );
    rerender(
      <ol>
        <ChatTurn message={message} streaming={'primeiro\n\nsegundo\n\nterc'} waiting={false} failed={false} />
      </ol>,
    );

    // The first paragraph is parsed once, when it settles; every delta after that parses the tail only.
    expect(renderMarkdown.mock.calls.map((c) => c[0])).toEqual(['primeiro\n\n', 'seg', 'segundo', 'primeiro\n\nsegundo\n\n', 'terc']);
  });

  it('renders the whole body once when the answer settles', () => {
    const { rerender } = render(
      <ol>
        <ChatTurn message={answer({ text: '' })} streaming={'primeiro\n\nsegundo'} waiting={false} failed={false} />
      </ol>,
    );
    renderMarkdown.mockClear();
    rerender(
      <ol>
        <ChatTurn message={answer({ text: 'primeiro\n\nsegundo' })} waiting={false} failed={false} />
      </ol>,
    );

    expect(renderMarkdown.mock.calls.map((c) => c[0])).toEqual(['primeiro\n\nsegundo']);
  });

  it('mounts every row with the enter motion class and reserves a line under "pensando…"', () => {
    const { container, rerender } = render(
      <ol>
        <ChatTurn message={answer({ text: '' })} waiting failed={false} />
      </ol>,
    );
    expect(container.querySelector('li')?.classList.contains('chat-enter')).toBe(true);
    // The placeholder's container keeps a minimum height, so the first delta does not change the row's height.
    expect(container.querySelector('.prose-termhub')?.classList.contains('min-h-10')).toBe(true);

    rerender(
      <ol>
        <ChatTurn message={answer({ role: 'user', text: 'oi' })} waiting={false} failed={false} />
      </ol>,
    );
    expect(container.querySelector('li')?.classList.contains('chat-enter')).toBe(true);
  });

  it('keeps a wide or unbreakable answer from scrolling the whole thread sideways', () => {
    const { container } = render(
      <ol>
        <ChatTurn message={answer()} waiting={false} failed={false} />
      </ol>,
    );

    // jsdom lays nothing out, so only the classes can be asserted: `break-words` for a long path,
    // `overflow-x-auto` for a wide GFM table, whose min-content width no amount of wrapping shrinks.
    const prose = container.querySelector('.prose-termhub');
    expect(prose?.classList.contains('break-words')).toBe(true);
    expect(prose?.classList.contains('overflow-x-auto')).toBe(true);
  });

  it("the person's own bubble lets a pasted path break anywhere, since `break-words` keeps its min-content width (TER-402)", () => {
    const path = '/home/pedrogoiania/.claude/projects/-home-pedrogoiania/ad2c903c/tool-results/mcp-termhub-blob-1790597704665-micfp6.jpg';
    render(<ChatTurn message={answer({ role: 'user', text: `olha ${path}` })} waiting={false} failed={false} />);
    const bubble = screen.getByText(`olha ${path}`).parentElement!;
    expect(bubble.className).toContain('[overflow-wrap:anywhere]');
    expect(bubble.className).not.toContain('break-words');
  });

  it('does not decorate an answer with no fence in it at all', () => {
    render(
      <ol>
        <ChatTurn message={answer()} waiting={false} failed={false} />
      </ol>,
    );

    // The rendered body is `<p>feito</p>`: there is no `<pre>` for the decoration to find, so it is
    // not run. It would return the same HTML — this is about not paying for a DOMParser round trip on
    // every delta of every prose-only answer.
    expect(decorateCodeBlocks).not.toHaveBeenCalled();
  });

  it('does decorate an answer that has a fence', () => {
    renderMarkdown.mockReturnValueOnce('<pre><code class="language-bash">npm test</code></pre>');
    render(
      <ol>
        <ChatTurn message={answer()} waiting={false} failed={false} />
      </ol>,
    );

    expect(decorateCodeBlocks).toHaveBeenCalledTimes(1);
  });

  it('renders a user message\'s attachments under its text, and a message with attachments only', () => {
    const attachment = { id: 'a1', name: 'relatorio.pdf', mime: 'application/pdf', kind: 'pdf' as const, bytes: 10, status: 'ready' as const, error_code: null, meta: null, created_at: '' };
    const { rerender } = render(
      <ol>
        <ChatTurn message={answer({ role: 'user', text: 'leia', attachments: [attachment] })} waiting={false} failed={false} />
      </ol>,
    );
    expect(screen.getByText('leia')).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Anexos da mensagem' })).toBeTruthy();

    rerender(
      <ol>
        <ChatTurn message={answer({ role: 'user', text: '', attachments: [attachment] })} waiting={false} failed={false} />
      </ol>,
    );
    expect(screen.getByRole('link', { name: /relatorio\.pdf/ })).toBeTruthy();
    expect(renderMarkdown).not.toHaveBeenCalled();
  });

  it('never parses the user\'s own words as Markdown', () => {
    render(
      <ol>
        <ChatTurn message={answer({ role: 'user', text: '**oi**' })} waiting={false} failed={false} />
      </ol>,
    );

    expect(renderMarkdown).not.toHaveBeenCalled();
  });

  describe('code blocks', () => {
    afterEach(() => {
      // jsdom has no clipboard by default; each test that added one must not leak it to the next.
      Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    });

    it('shows the language header and a copy button whose accessible name says copying', () => {
      renderMarkdown.mockReturnValueOnce('<pre><code class="language-bash">npm test\n</code></pre>');
      const { getByRole, getByText } = render(
        <ol>
          <ChatTurn message={answer()} waiting={false} failed={false} />
        </ol>,
      );

      expect(getByText('bash')).not.toBeNull();
      expect(getByRole('button', { name: /copiar/i })).not.toBeNull();
    });

    /** Renders one answer whose body is a single fence, and hands back its copy button. */
    function renderFence(): { button: HTMLElement; live: () => string | null } {
      renderMarkdown.mockReturnValueOnce('<pre><code class="language-bash">npm test</code></pre>');
      const { getByRole, container } = render(
        <ol>
          <ChatTurn message={answer()} waiting={false} failed={false} />
        </ol>,
      );
      return {
        button: getByRole('button', { name: /copiar/i }),
        live: () => container.querySelector('[data-copy-live]')?.textContent ?? null,
      };
    }

    it('clicking copy calls navigator.clipboard.writeText with exactly the code\'s text', () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      // A trailing newline is how a fenced block's `<code>` renders (see markdown.test.ts) — it must
      // not land on the clipboard, and neither must the header's own text.
      renderMarkdown.mockReturnValueOnce('<pre><code class="language-bash">npm test &amp;&amp; echo &lt;ok&gt;\n</code></pre>');
      const { getByRole } = render(
        <ol>
          <ChatTurn message={answer()} waiting={false} failed={false} />
        </ol>,
      );

      fireEvent.click(getByRole('button', { name: /copiar/i }));

      expect(writeText).toHaveBeenCalledWith('npm test && echo <ok>');
    });

    it('says "copiado" on the button and writes it into the live region the block was built with', async () => {
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockResolvedValue(undefined) }, configurable: true });
      const { button, live } = renderFence();
      // The region is part of the figure from the start — that is the half a screen reader needs; that
      // it is spoken is a browser behaviour no jsdom test can observe.
      expect(live()).toBe('');

      fireEvent.click(button);

      await waitFor(() => expect(button.textContent).toBe('Copiado ✓'));
      expect(live()).toBe('Código copiado');
      expect(button.getAttribute('aria-label')).toBe('Código copiado');
      expect(button.getAttribute('data-copy-state')).toBe('copied');
    });

    it('goes back to "Copiar" about 2 s after the copy', async () => {
      vi.useFakeTimers();
      try {
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockResolvedValue(undefined) }, configurable: true });
        const { button, live } = renderFence();

        fireEvent.click(button);
        await vi.advanceTimersByTimeAsync(0);
        expect(button.textContent).toBe('Copiado ✓');

        await vi.advanceTimersByTimeAsync(1900);
        expect(button.textContent).toBe('Copiado ✓');

        await vi.advanceTimersByTimeAsync(200);
        expect(button.textContent).toBe('Copiar');
        expect(button.getAttribute('aria-label')).toBe('Copiar código');
        expect(button.hasAttribute('data-copy-state')).toBe(false);
        expect(live()).toBe('');
      } finally {
        vi.useRealTimers();
      }
    });

    it('a second click restarts the window and still reverts to "Copiar", not to "Copiado ✓"', async () => {
      vi.useFakeTimers();
      try {
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockResolvedValue(undefined) }, configurable: true });
        const { button } = renderFence();

        fireEvent.click(button);
        await vi.advanceTimersByTimeAsync(1500);
        fireEvent.click(button);
        await vi.advanceTimersByTimeAsync(1000);
        // 2.5 s after the first click, 1 s after the second: still the outcome.
        expect(button.textContent).toBe('Copiado ✓');

        await vi.advanceTimersByTimeAsync(1100);
        expect(button.textContent).toBe('Copiar');
      } finally {
        vi.useRealTimers();
      }
    });

    describe('without a working Clipboard API (insecure context, WebView)', () => {
      afterEach(() => {
        // jsdom has no execCommand; each test that added one removes it.
        delete (document as { execCommand?: unknown }).execCommand;
      });

      it('falls back to execCommand when there is no navigator.clipboard, with the exact text', async () => {
        Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
        let copied: string | null = null;
        const execCommand = vi.fn((command: string) => {
          // What a real browser copies: the selection, which is the fallback textarea's value.
          copied = (document.activeElement as HTMLTextAreaElement | null)?.value ?? null;
          return command === 'copy';
        });
        Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true, writable: true });
        renderMarkdown.mockReturnValueOnce('<pre><code class="language-text">Oi, pessoal! 👋\n\nLinha 2 🎉\n</code></pre>');
        const { getByRole } = render(
          <ol>
            <ChatTurn message={answer()} waiting={false} failed={false} />
          </ol>,
        );
        const button = getByRole('button', { name: /copiar/i });

        fireEvent.click(button);

        await waitFor(() => expect(button.textContent).toBe('Copiado ✓'));
        expect(execCommand).toHaveBeenCalledWith('copy');
        expect(copied).toBe('Oi, pessoal! 👋\n\nLinha 2 🎉');
        // The off-screen textarea is gone again.
        expect(document.querySelector('textarea')).toBeNull();
      });

      it('falls back to execCommand when writeText rejects (Firefox without the permission, an unfocused document)', async () => {
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockRejectedValue(new Error('not allowed')) }, configurable: true });
        const execCommand = vi.fn(() => true);
        Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true, writable: true });
        const { button, live } = renderFence();

        fireEvent.click(button);

        await waitFor(() => expect(button.textContent).toBe('Copiado ✓'));
        expect(execCommand).toHaveBeenCalledWith('copy');
        expect(live()).toBe('Código copiado');
      });

      it('says "Falhou" when the fallback fails too, instead of a tap that does nothing', async () => {
        Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
        Object.defineProperty(document, 'execCommand', { value: vi.fn(() => false), configurable: true, writable: true });
        const { button, live } = renderFence();

        expect(() => fireEvent.click(button)).not.toThrow();

        await waitFor(() => expect(button.textContent).toBe('Falhou'));
        expect(live()).toBe('Não foi possível copiar o código');
        expect(button.getAttribute('data-copy-state')).toBe('failed');
      });

      it('says "Falhou" when there is no execCommand either', async () => {
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockRejectedValue(new Error('not allowed')) }, configurable: true });
        const { button, live } = renderFence();

        fireEvent.click(button);

        await waitFor(() => expect(button.textContent).toBe('Falhou'));
        expect(live()).toBe('Não foi possível copiar o código');
      });
    });

    it('gives a fence without a language a button too, and inline code none', () => {
      renderMarkdown.mockReturnValueOnce('<p>rode <code>npm test</code></p><pre><code>sem linguagem\n</code></pre>');
      const { getAllByRole, getByText } = render(
        <ol>
          <ChatTurn message={answer()} waiting={false} failed={false} />
        </ol>,
      );

      expect(getAllByRole('button', { name: /copiar/i })).toHaveLength(1);
      expect(getByText('código')).not.toBeNull();
    });

    describe('download (TER-1084)', () => {
      beforeEach(() => {
        downloadText.mockClear();
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 9, 14, 16, 30));
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      it('puts a "Baixar como arquivo" button next to copy, focusable, on every fence and none on inline code', () => {
        renderMarkdown.mockReturnValueOnce('<p>rode <code>npm test</code></p><pre><code>sem linguagem\n</code></pre><pre><code class="language-json">{}\n</code></pre>');
        const { getAllByRole } = render(
          <ol>
            <ChatTurn message={answer()} waiting={false} failed={false} />
          </ol>,
        );

        const buttons = getAllByRole('button', { name: 'Baixar como arquivo' });
        expect(buttons).toHaveLength(2);
        expect(buttons[0].tagName).toBe('BUTTON');
        expect(buttons[0].textContent).toBe('Baixar');
        // Same toolbar as copy: the two sit together in the block's header.
        expect(buttons[0].parentElement?.querySelector('[data-copy]')).not.toBeNull();
      });

      it('downloads a multi-line text block as a .txt with exactly its content, emojis and line breaks included', () => {
        renderMarkdown.mockReturnValueOnce('<pre><code class="language-text">Prompt integração Keycloak\nlinha 2 🚀\n\nfim &lt;ok&gt;\n</code></pre>');
        const { getByRole } = render(
          <ol>
            <ChatTurn message={answer()} waiting={false} failed={false} />
          </ol>,
        );

        fireEvent.click(getByRole('button', { name: 'Baixar como arquivo' }));
        expect(downloadText).toHaveBeenCalledWith('prompt-integracao-keycloak-2026-10-14-1630.txt', 'Prompt integração Keycloak\nlinha 2 🚀\n\nfim <ok>\n');
      });

      it.each([
        ['bash', 'sh'],
        ['json', 'json'],
        ['toml', 'toml'],
      ])('a ```%s block downloads as .%s', (language, ext) => {
        renderMarkdown.mockReturnValueOnce(`<pre><code class="language-${language}">valor\n</code></pre>`);
        const { getByRole } = render(
          <ol>
            <ChatTurn message={answer()} waiting={false} failed={false} />
          </ol>,
        );

        fireEvent.click(getByRole('button', { name: 'Baixar como arquivo' }));
        expect(downloadText).toHaveBeenCalledWith(`valor-2026-10-14-1630.${ext}`, 'valor\n');
      });

      it('does not copy when the download is clicked', () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
        renderMarkdown.mockReturnValueOnce('<pre><code>x\n</code></pre>');
        const { getByRole } = render(
          <ol>
            <ChatTurn message={answer()} waiting={false} failed={false} />
          </ol>,
        );

        fireEvent.click(getByRole('button', { name: 'Baixar como arquivo' }));
        expect(writeText).not.toHaveBeenCalled();
        expect(downloadText).toHaveBeenCalledTimes(1);
      });
    });

    it('does not throw when writeText returns something that is not a promise', () => {
      // The old code called `.then` on whatever came back: an implementation that returns undefined
      // threw straight out of the click handler, which reads as the same dead tap.
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(() => undefined) }, configurable: true });
      const { button } = renderFence();

      expect(() => fireEvent.click(button)).not.toThrow();
    });
  });

  describe('usage limit and account swap (TER-588)', () => {
    it('says the account hit its usage limit, and when it comes back, instead of "parou no meio"', () => {
      const notice = { kind: 'usage_limit' as const, account: 'Pessoal', resets_at: null, fallback: 'none_free' as const };
      render(
        <ol>
          <ChatTurn message={answer({ text: '', error_code: 'USAGE_LIMIT', notice })} waiting={false} failed />
        </ol>,
      );
      expect(screen.getByText('A conta "Pessoal" do Claude atingiu o limite de uso. Nenhuma outra conta do Claude desta máquina tem limite livre agora.')).toBeTruthy();
      expect(screen.queryByText(/parou no meio/)).toBeNull();
    });

    it('names the other failures the CLI reports', () => {
      render(
        <ol>
          <ChatTurn message={answer({ id: 'm1', text: '', error_code: 'MODEL_UNAVAILABLE' })} waiting={false} failed />
          <ChatTurn message={answer({ id: 'm2', text: '', error_code: 'AUTH_FAILED' })} waiting={false} failed />
          <ChatTurn message={answer({ id: 'm3', text: '', error_code: 'SUBSCRIPTION_BLOCKED' })} waiting={false} failed />
        </ol>,
      );
      expect(screen.getByText(/não reconhece o modelo/)).toBeTruthy();
      expect(screen.getByText(/não está logada/)).toBeTruthy();
      expect(screen.getByText(/assinatura do Claude da conta deste chat foi recusada/)).toBeTruthy();
      expect(screen.queryByText(/parou no meio/)).toBeNull();
    });

    it('says which account took over above an answer another account gave', () => {
      render(
        <ol>
          <ChatTurn message={answer({ notice: { kind: 'account_swap', from: null, to: 'Trabalho', resets_at: null } })} waiting={false} failed={false} />
        </ol>,
      );
      expect(screen.getByText('A conta padrão do Claude desta máquina atingiu o limite de uso; a conta "Trabalho" assumiu esta resposta.')).toBeTruthy();
    });
  });

  it('renders what a message answers above its text, and marks the row with its id (TER-447)', () => {
    const { container } = render(
      <ol>
        <ChatTurn message={answer({ id: 'm9', role: 'user', text: 'faz de novo', reply_to: { id: 'm1', role: 'assistant', excerpt: 'Abri a aba' } })} waiting={false} failed={false} />
      </ol>,
    );
    expect(container.querySelector('[data-message-id="m9"]')).not.toBeNull();
    const quote = screen.getByRole('button', { name: 'Ver mensagem original: Concierge, Abri a aba' });
    expect(quote.compareDocumentPosition(screen.getByText('faz de novo')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("links the URLs of the person's own message, as typed otherwise (TER-1089)", () => {
    render(
      <ol>
        <ChatTurn message={answer({ role: 'user', text: 'abre http://192.168.68.114:8765/a.png. e **isto**' })} waiting={false} failed={false} />
      </ol>,
    );
    const link = screen.getByRole('link', { name: 'http://192.168.68.114:8765/a.png' });
    expect(link.getAttribute('href')).toBe('http://192.168.68.114:8765/a.png');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(screen.getByText(/e \*\*isto\*\*/)).toBeTruthy();
  });

  it('offers "Responder" only on a row that can be answered (TER-447)', () => {
    const onReply = vi.fn();
    const { rerender } = render(<ol><ChatTurn message={answer()} waiting={false} failed={false} onReply={onReply} /></ol>);
    fireEvent.click(screen.getByRole('button', { name: 'Responder' }));
    expect(onReply).toHaveBeenCalledWith(expect.objectContaining({ id: 'm1' }));
    rerender(<ol><ChatTurn message={answer({ text: '' })} waiting failed={false} onReply={onReply} /></ol>);
    expect(screen.queryByRole('button', { name: 'Responder' })).toBeNull();
  });
});

describe('ChatTurn: Markdown paths (TER-941)', () => {
  it('links a path and opens it in the app on a click, pinned on a double click', async () => {
    appNavigate.mockClear();
    render(
      <ol>
        <ChatTurn message={answer({ text: 'Relatório em ~/r.md' })} waiting={false} failed={false} projectId="p1" />
      </ol>,
    );
    const link = screen.getByRole('link', { name: '~/r.md' });
    expect(link.getAttribute('href')).toBe('/projects/p1?file=%7E%2Fr.md');
    fireEvent.click(link, { detail: 1 });
    fireEvent.click(link, { detail: 2 });
    expect(appNavigate.mock.calls).toEqual([['/projects/p1?file=%7E%2Fr.md'], ['/projects/p1?file=%7E%2Fr.md&pin=1']]);
  });

  it('outside a project, links to the file page', () => {
    render(
      <ol>
        <ChatTurn message={answer({ text: 'veja /tmp/a.md' })} waiting={false} failed={false} />
      </ol>,
    );
    expect(screen.getByRole('link', { name: '/tmp/a.md' }).getAttribute('href')).toBe('/files?file=%2Ftmp%2Fa.md');
  });
});

// TER-1267: when each message was written, small under its words, on the reader's clock.
describe('ChatTurn time', () => {
  const at = new Date(2026, 11, 7, 9, 5).toISOString();

  it('shows the time under an answer and inside the person\'s bubble', () => {
    const { container, unmount } = render(<ChatTurn message={answer({ text: 'oi!', created_at: at })} waiting={false} failed={false} />);
    expect(container.querySelector('time')?.textContent).toBe('09:05');
    expect(container.querySelector('time')?.getAttribute('datetime')).toBe(at);
    unmount();
    render(<ChatTurn message={answer({ role: 'user', text: 'olá', created_at: at })} waiting={false} failed={false} />);
    expect(screen.getByText('09:05')).toBeTruthy();
  });

  it('leaves it out while the answer is still "pensando…"', () => {
    const { container } = render(<ChatTurn message={answer({ text: '', created_at: at })} waiting failed={false} />);
    expect(container.querySelector('time')).toBeNull();
  });
});
