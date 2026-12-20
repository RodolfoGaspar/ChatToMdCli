import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
  cleanTitle,
  parseConversation,
  parseConversationUrl,
  parseReport,
  parseSidebar,
} from '../src/platforms/gemini/parse.js';
import { scrollUntilStable } from '../src/platforms/gemini/scroll.js';

const fixture = (name: string): Promise<string> =>
  readFile(new URL(`./fixtures/gemini/${name}.html`, import.meta.url), 'utf8');

describe('gemini: conversa', () => {
  it('extrai pergunta, código, tabela, cartões e fórmulas', async () => {
    const { title, messages } = parseConversation(await fixture('codigo-e-tabela'));
    expect(title).toBe('Contador de maçãs');
    expect(messages).toEqual([
      { role: 'user', markdown: 'Como conto maçãs em Python?\n\nMostre também uma tabela.' },
      {
        role: 'assistant',
        markdown: [
          'Use a função `len`:',
          '```python\nprint(len(["fuji", "gala"]))\n```',
          '| Tipo | Total |\n| --- | --- |\n| **Fuji** | 3 |\n| Gala | 5 |',
          '```\nmaçã = 1\n```',
          '**Banca Fictícia**: 4,5 estrelas · Rua Inventada, 1',
          'A soma é $3 + 5 = 8$.',
          '$$\n\\sum_{i=1}^{n} i\n$$',
        ].join('\n\n'),
      },
    ]);
  });

  it('sem título na aba, usa o começo da primeira pergunta', async () => {
    const { title } = parseConversation(await fixture('gem-sem-titulo'));
    expect(title).toBe('Sugira um nome para um barco de papel que vai atravessar uma…');
  });

  it('marca mensagens só com anexo e imagens geradas', async () => {
    const { messages } = parseConversation(await fixture('gem-sem-titulo'));
    expect(messages.slice(2)).toEqual([
      { role: 'user', markdown: '*(mensagem sem texto: imagem ou anexo)*' },
      { role: 'assistant', markdown: 'Belo barco!\n\n![imagem gerada]()' },
    ]);
  });

  it('marca documentos e áudio na conversa e descarta o plano de pesquisa', async () => {
    const { messages } = parseConversation(await fixture('deep-research'));
    expect(messages.map((m) => m.markdown)).toEqual([
      'Pesquise a história das pipas.',
      'Este é o plano.',
      'Iniciar pesquisa',
      'Concluí a pesquisa.\n\n*(documento: História das pipas)*\n\n*(áudio: Podcast das pipas)*',
    ]);
  });

  it('lê o relatório do Deep Research só com as fontes usadas', async () => {
    expect(parseReport(await fixture('deep-research'))).toEqual({
      role: 'assistant',
      markdown:
        '# Relatório fictício sobre pipas\n\n## Origem\n\nTexto inventado.\n\n' +
        '## Fontes\n\n- [Pipas \\[guia\\]](<https://example.invalid/pipas>)',
    });
  });

  it('falha em vez de devolver uma conversa vazia', () => {
    expect(() => parseConversation('<title>Gemini</title><p>outra página</p>')).toThrow(/layout/);
  });
});

describe('gemini: barra lateral e URLs', () => {
  it('lista conversas e Gems na ordem, sem repetir nem incluir outros links', async () => {
    expect(parseSidebar(await fixture('barra-lateral'))).toEqual([
      { id: 'aaaa111122223333', url: 'https://gemini.google.com/app/aaaa111122223333', pinned: true },
      { id: 'bbbb111122223333', url: 'https://gemini.google.com/gem/gemficticio01/bbbb111122223333' },
      { id: 'cccc111122223333', url: 'https://gemini.google.com/app/cccc111122223333' },
    ]);
  });

  it('aceita /u/N e descarta parâmetros', () => {
    expect(parseConversationUrl('https://gemini.google.com/u/1/app/aaaa1111?hl=pt')).toEqual({
      id: 'aaaa1111',
      url: 'https://gemini.google.com/u/1/app/aaaa1111',
    });
  });

  it.each([
    ['Contador de maçãs - Google Gemini', 'Contador de maçãs'],
    ['\u200eContador de maçãs - Gemini', 'Contador de maçãs'],
    ['Google Gemini', undefined],
    ['', undefined],
  ])('limpa o título %j', (raw, expected) => {
    expect(cleanTitle(raw)).toBe(expected);
  });
});

describe('gemini: rolagem', () => {
  /** Lista simulada: cada rolagem revela o próximo total; o relógio é falso. */
  function fakeList(totals: number[]) {
    let clock = 0;
    let step = 0;
    return {
      scrolls: () => step,
      opts: {
        count: async () => totals[Math.min(step, totals.length - 1)]!,
        scroll: async () => void step++,
        sleep: async (ms: number) => void (clock += ms),
        now: () => clock,
      },
    };
  }

  it('para depois de duas tentativas seguidas sem crescer', async () => {
    const list = fakeList([10, 20, 20, 35]);
    expect(await scrollUntilStable(list.opts)).toEqual({ count: 35, timedOut: false });
    expect(list.scrolls()).toBe(5);
  });

  it('para ao chegar na quantidade pedida', async () => {
    const list = fakeList([10, 20, 30]);
    expect(await scrollUntilStable({ ...list.opts, target: 15 })).toEqual({ count: 20, timedOut: false });
  });

  it('avisa quando o tempo máximo estoura', async () => {
    const list = fakeList(Array.from({ length: 1000 }, (_, i) => i + 1));
    expect((await scrollUntilStable({ ...list.opts, maxMs: 5000 })).timedOut).toBe(true);
  });
});
