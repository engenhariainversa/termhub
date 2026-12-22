import { fillsColumn } from './answer-width';

// TER-1361: an answer with Markdown blocks takes the bubble's whole width, so its text is never measured
// against a width that depends on itself.
describe('fillsColumn', () => {
  it('keeps a short one-line answer as wide as its text', () => {
    expect(fillsColumn('Ok, feito.')).toBe(false);
    expect(fillsColumn('Pedi à aba "Status PRs do Pedro" para checar agora o #1781.')).toBe(false);
    expect(fillsColumn('')).toBe(false);
  });

  it('fills the column for an answer of several lines', () => {
    expect(fillsColumn('O pedido está feito.\n\n**Ainda falta:**\n- Teste num aparelho')).toBe(true);
    expect(fillsColumn('linha um\nlinha dois')).toBe(true);
  });

  it('fills the column for a block on a single line: a list, a heading, a quote, a table or a fence', () => {
    for (const text of ['- um item', '* um item', '+ um item', '1. primeiro', '2) segundo', '# Título', '> citação', '| a | b |', '```sh']) {
      expect(fillsColumn(text)).toBe(true);
    }
  });

  it('ignores the spaces around the text', () => {
    expect(fillsColumn('  Ok.  \n')).toBe(false);
    expect(fillsColumn('\n  - item')).toBe(true);
  });
});
