import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { silentLog } from '../src/log.js';
import {
  PerplexityApiError,
  PerplexityClient,
  threadPath,
  type RawRequest,
  type RawResponse,
} from '../src/platforms/perplexity/api.js';
import { createPerplexityExtractor } from '../src/platforms/perplexity/index.js';
import {
  Footnotes,
  parseConversationUrl,
  parseListItem,
  parseThread,
  resolveCitations,
  toIso,
  type ApiListItem,
  type ApiThread,
} from '../src/platforms/perplexity/parse.js';
import { emptyState } from '../src/state.js';
import { syncPlatform } from '../src/sync.js';
import { renderBody } from '../src/writer.js';
import { tempDir } from './helpers.js';

const fixture = async <T = ApiThread>(name: string): Promise<T> =>
  JSON.parse(await readFile(new URL(`./fixtures/perplexity/${name}.json`, import.meta.url), 'utf8')) as T;

const ref = (id: string) => ({ id, url: `https://www.perplexity.ai/session/${id}` });
const noPause = async () => {};

describe('perplexity: conversa com várias perguntas encadeadas', () => {
  it('pareia cada pergunta com a sua resposta, na ordem, sem rascunhos nem plano', async () => {
    const conv = parseThread(await fixture('encadeada'), { ref: ref('00000000-0000-4000-8000-00000000a001') });
    expect(conv.messages.map((m) => [m.role, m.markdown.split('\n')[0]])).toEqual([
      ['user', 'Qual a melhor época para plantar tomate na horta de casa?'],
      ['assistant', 'Na maior parte do Brasil, o tomate vai bem entre **agosto e outubro**.[^1]'],
      ['user', 'E em vaso, no apartamento?'],
      ['assistant', 'Use um vaso de **20 litros** ou mais.[^4] A rega pode ser diária no verão.[^3]'],
      ['user', 'Resuma em uma frase.'],
      ['assistant', 'Plante de agosto a outubro, com sol pleno e vaso grande.[^1][^4]'],
    ]);
    const all = JSON.stringify(conv);
    expect(all).not.toContain('Rascunho');
    expect(all).not.toContain('passo interno');
  });

  it('ordena as perguntas pela data, mesmo que a API mande fora de ordem', async () => {
    const thread = await fixture('encadeada');
    thread.entries = [...(thread.entries ?? [])].reverse();
    const conv = parseThread(thread, { ref: ref('x') });
    expect(conv.messages[0]?.markdown).toBe('Qual a melhor época para plantar tomate na horta de casa?');
    expect(conv.messages[4]?.markdown).toBe('Resuma em uma frase.');
  });

  it('transforma as citações em rodapé e reaproveita o número das fontes repetidas', async () => {
    const conv = parseThread(await fixture('encadeada'), { ref: ref('x') });
    const [, first, , second, , third] = conv.messages.map((m) => m.markdown);
    expect(first).toBe(
      [
        'Na maior parte do Brasil, o tomate vai bem entre **agosto e outubro**.[^1]',
        '',
        '- Prefira sol pleno.[^2]',
        '- Regue sem molhar as folhas.[^3]',
        '',
        'Fonte inexistente não vira nota.',
        '',
        '[^1]: [Guia fictício da horta](<https://horta.example.org/tomate>)',
        '[^2]: [Sol e hortaliças](<https://sol.example.org/>)',
        '[^3]: [Rega sem fungos](<https://rega.example.org/folhas>)',
      ].join('\n'),
    );
    // Só a fonte nova ganha definição; a rega (já citada) reaproveita o [^3].
    expect(second).toContain('[^4]: [Vasos grandes](<https://vasos.example.org/tamanhos>)');
    expect(second).not.toContain('[^3]:');
    expect(third).not.toMatch(/\[\^\d+\]:/);

    // Cada definição aparece uma vez só na nota inteira.
    const body = renderBody('perplexity', conv);
    for (const n of [1, 2, 3, 4]) expect(body.split(`[^${n}]:`).length - 1).toBe(1);
  });

  it('remove o espaço inseparável antes da citação e não mexe em código', async () => {
    const conv = parseThread(await fixture('encadeada'), { ref: ref('x') });
    const body = renderBody('perplexity', conv);
    expect(body).not.toContain('\u00a0');
    expect(body).toContain("lista[1] = 'não é citação'");
    expect(body).toContain('E `x[2]` também não.');
  });

  it('usa a primeira pergunta como título, as datas e o modelo da última resposta', async () => {
    const conv = parseThread(await fixture('encadeada'), { ref: ref('00000000-0000-4000-8000-00000000a001') });
    expect(conv.title).toBe('Qual a melhor época para plantar tomate na horta de casa?');
    expect(conv.createdAt).toBe('2026-11-02T13:00:00.000Z');
    expect(conv.updatedAt).toBe('2026-11-02T13:20:00.000Z');
    expect(conv.messages[0]?.createdAt).toBe('2026-11-02T13:00:00.000Z');
    expect(conv.model).toBe('modelo-ficticio-b');
    expect(conv.messages[1]?.model).toBe('modelo-ficticio-a');
    expect(conv.url).toBe('https://www.perplexity.ai/session/00000000-0000-4000-8000-00000000a001');
  });

  it('corta título longo e cai no título da thread quando não há pergunta', async () => {
    const thread = await fixture('encadeada');
    const longo = 'palavra '.repeat(20);
    thread.entries![0]!.query_str = longo;
    expect(parseThread(thread, { ref: ref('x') }).title).toBe(`${longo.trim().slice(0, 60).trimEnd()}…`);
    for (const e of thread.entries!) e.query_str = '';
    const conv = parseThread(thread, { ref: ref('x') });
    expect(conv.title).toBe('Qual a melhor época para plantar tomate na horta de casa?');
    expect(conv.messages[0]?.markdown).toBe('*(mensagem sem texto: imagem ou anexo)*');
  });

  it('falha em vez de gerar uma nota vazia quando nenhuma resposta tem texto', () => {
    const thread: ApiThread = { entries: [{ query_str: 'Pergunta?', blocks: [{ intended_usage: 'plan' }] }] };
    expect(() => parseThread(thread, { ref: ref('x') })).toThrow(/nenhuma resposta/);
  });
});

describe('perplexity: Deep Research', () => {
  it('exporta o relatório como uma mensagem do assistente, com as fontes citadas em rodapé', async () => {
    const conv = parseThread(await fixture('deep-research'), { ref: ref('00000000-0000-4000-8000-00000000a002') });
    expect(conv.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    const report = conv.messages[1]!.markdown;
    expect(report.startsWith('# Autonomia de bicicletas elétricas urbanas')).toBe(true);
    expect(report).toContain('| Bateria | alto |');
    expect(report).toContain('entre **40 e 80 km**.[^1][^2]');
    expect(report).toContain('A bateria continua sendo o fator principal.[^1]');
    expect(report).toContain('Escolha a bateria pelo trajeto diário.[^2]');
    expect(report).toContain('[^1]: [Baterias \\[teste\\] fictícias](<https://bateria.example.org/autonomia>)');
    // Sem nome, o rótulo é o domínio.
    expect(report).toContain('[^2]: [ciclo.example.org](<https://www.ciclo.example.org/urbano>)');
    expect(report).toContain('[^3]: [Relevo e consumo](<https://relevo.example.org/subidas>)');
    expect(report).not.toContain('nao-citada');
    expect(report).not.toContain('Buscar dados');
    expect(conv.title).toBe('Faça uma pesquisa aprofundada sobre a autonomia de bicicleta…');
    expect(conv.model).toBe('pesquisa-ficticia');
  });
});

describe('perplexity: citações', () => {
  it('não confunde link, referência nem rodapé com citação', () => {
    const notes = new Footnotes();
    const src = [{ name: 'A', url: 'https://a.example.org/' }];
    expect(resolveCitations('Veja [1](https://x.example.org/) e [^1] e\n[1]: nota', src, notes)).toBe(
      'Veja [1](https://x.example.org/) e [^1] e\n[1]: nota',
    );
  });

  it('cita a mesma fonte de novo quando não está colada na anterior', () => {
    const out = resolveCitations('Um.[1] Dois.[1]', [{ name: 'A', url: 'https://a.example.org/' }], new Footnotes());
    expect(out).toBe('Um.[^1] Dois.[^1]\n\n[^1]: [A](<https://a.example.org/>)');
  });

  it('fonte sem URL vira definição só com o nome', () => {
    const out = resolveCitations('Texto.[1]', [{ name: 'Arquivo enviado', url: '' }], new Footnotes());
    expect(out).toBe('Texto.[^1]\n\n[^1]: Arquivo enviado');
  });
});

describe('perplexity: URLs, listagem e datas', () => {
  it('aceita /session/ e o formato antigo /search/', () => {
    expect(parseConversationUrl('https://www.perplexity.ai/session/00000000-0000-4000-8000-00000000a001')).toBe(
      '00000000-0000-4000-8000-00000000a001',
    );
    expect(parseConversationUrl('/search/plantar-tomate-AbC123.x')).toBe('plantar-tomate-AbC123.x');
    expect(parseConversationUrl('https://www.perplexity.ai/library')).toBeUndefined();
    expect(parseConversationUrl('https://example.invalid/session/abc')).toBeUndefined();
  });

  it('lista sem updatedAt (mudança pelo hash) e ignora itens sem id', async () => {
    const items = await fixture<ApiListItem[]>('listagem');
    const refs = items.map(parseListItem);
    expect(refs[0]).toEqual({
      id: '00000000-0000-4000-8000-00000000a001',
      url: 'https://www.perplexity.ai/session/00000000-0000-4000-8000-00000000a001',
      title: 'Qual a melhor época para plantar tomate na horta de casa?',
    });
    expect(refs[2]).toEqual({ id: '00000000-0000-4000-8000-00000000a003', url: expect.stringContaining('/session/') });
    expect(refs[3]).toBeUndefined();
    expect(refs.some((r) => r && 'updatedAt' in r)).toBe(false);
  });

  it('trata datas sem fuso como UTC', () => {
    expect(toIso('2026-11-02T13:00:00.123456')).toBe('2026-11-02T13:00:00.123Z');
    expect(toIso('2026-11-02T10:00:00.000000-03:00')).toBe('2026-11-02T13:00:00.000Z');
    expect(toIso('lixo')).toBeUndefined();
    expect(toIso(null)).toBeUndefined();
  });
});

/** Servidor falso: listagem paginada por offset e threads por slug. */
function fakeServer(list: ApiListItem[], threads: Record<string, ApiThread | ApiThread[]>) {
  const calls: string[] = [];
  const request: RawRequest = async (p, init) => {
    calls.push(`${init?.method ?? 'GET'} ${p.split('?')[0]}`);
    if (p.startsWith('/api/auth/session')) return { status: 200, body: { user: { id: 'usuario-ficticio' } } };
    if (p.startsWith('/rest/thread/list_ask_threads')) {
      const { limit, offset } = init?.json as { limit: number; offset: number };
      return { status: 200, body: list.slice(offset, offset + limit) };
    }
    const m = p.match(/^\/rest\/thread\/([^?]+)\?.*offset=(\d+)/);
    const pages = m ? threads[decodeURIComponent(m[1]!)] : undefined;
    if (!pages) return { status: 404, body: {} };
    const arr = Array.isArray(pages) ? pages : [pages];
    const offset = Number(m![2]);
    let seen = 0;
    for (const t of arr) {
      if (seen === offset) return { status: 200, body: structuredClone(t) };
      seen += t.entries?.length ?? 0;
    }
    return { status: 200, body: { entries: [], has_next_page: false } };
  };
  return { request, calls };
}

describe('perplexity: cliente da API', () => {
  it('não pede os blocos de abas e de fluxo, que tiram a resposta do markdown_block', () => {
    const p = threadPath('slug-ficticio', 20);
    expect(p).toMatch(/^\/rest\/thread\/slug-ficticio\?/);
    expect(p).toContain('from_first=true');
    expect(p).toContain('offset=20');
    expect(p).not.toMatch(/answer_tabs|workflow/);
  });

  it('pagina a listagem por offset até o limite, com pausa entre as páginas', async () => {
    const list = Array.from({ length: 45 }, (_, i) => ({ slug: `slug-${i}` }));
    const { request, calls } = fakeServer(list, {});
    let pauses = 0;
    const client = new PerplexityClient({ request, sleep: noPause });
    const got: string[] = [];
    for await (const item of client.listThreads(30, async () => void pauses++)) got.push(item.slug!);
    expect(got).toHaveLength(30);
    expect(got[29]).toBe('slug-29');
    expect(calls.filter((c) => c.includes('list_ask_threads'))).toHaveLength(2);
    expect(pauses).toBe(1);
  });

  it('junta as páginas de uma conversa longa', async () => {
    const thread = await fixture('encadeada');
    const [a, b, c] = thread.entries!;
    const { request } = fakeServer([], {
      longa: [
        { ...thread, entries: [a!, b!], has_next_page: true },
        { ...thread, entries: [c!], has_next_page: false },
      ],
    });
    const client = new PerplexityClient({ request, sleep: noPause });
    const { thread: full, truncated } = await client.getThread('longa', noPause);
    expect(full.entries).toHaveLength(3);
    expect(truncated).toBe(false);
  });

  it('espera e tenta de novo depois de um 429, e explica 401 e Cloudflare', async () => {
    const sleeps: number[] = [];
    const answers: RawResponse[] = [{ status: 429, body: undefined }, { status: 200, body: [] }];
    const client = new PerplexityClient({
      request: async () => answers.shift()!,
      sleep: async (ms) => void sleeps.push(ms),
      backoffMs: [5],
    });
    const items = [];
    for await (const i of client.listThreads(5, noPause)) items.push(i);
    expect(sleeps).toEqual([5]);

    const expired = new PerplexityClient({ request: async () => ({ status: 401, body: {} }), sleep: noPause });
    await expect(expired.getThread('x', noPause)).rejects.toThrow(/relogar/);
    const cf = new PerplexityClient({ request: async () => ({ status: 200, body: undefined }), sleep: noPause });
    await expect(cf.getThread('x', noPause)).rejects.toBeInstanceOf(PerplexityApiError);
  });
});

describe('perplexity: sync', () => {
  async function setup() {
    const list = await fixture<ApiListItem[]>('listagem');
    const { request, calls } = fakeServer(list.slice(0, 2), {
      '00000000-0000-4000-8000-00000000a001': await fixture('encadeada'),
      '00000000-0000-4000-8000-00000000a002': await fixture('deep-research'),
    });
    const extractor = createPerplexityExtractor({ makeRequest: () => request, sleep: noPause });
    const vault = await tempDir();
    const config = parseConfig({ vaultPath: vault, maxPerRun: 50, delayMs: [1, 2] }, { LOCALAPPDATA: vault });
    const state = emptyState();
    const run = () =>
      syncPlatform(
        { config, state, extractor, page: {} as Page, log: silentLog, persistState: async () => {}, sleep: noPause },
        { limit: 3 },
      );
    return { vault, config, run, calls, extractor };
  }

  it('grava as notas na primeira execução e não regrava nada na segunda', async () => {
    const { vault, run, extractor } = await setup();
    expect(await extractor.isLoggedIn({} as Page)).toBe(true);

    const first = await run();
    expect(first).toMatchObject({ exported: 2, unchanged: 0, errors: 0 });
    const folder = path.join(vault, 'AI', 'perplexity');
    const files = (await readdir(folder)).sort();
    expect(files).toEqual([
      'Faça uma pesquisa aprofundada sobre a autonomia de bicicleta….md',
      'Qual a melhor época para plantar tomate na horta de casa.md',
    ]);
    const note = await readFile(path.join(folder, files[1]!), 'utf8');
    expect(note).toContain('platform: "perplexity"');
    expect(note).toContain('## 🤖 Perplexity');
    const before = await Promise.all(files.map((f) => readFile(path.join(folder, f), 'utf8')));

    const second = await run();
    expect(second).toMatchObject({ exported: 0, unchanged: 2, errors: 0 });
    const after = await Promise.all(files.map((f) => readFile(path.join(folder, f), 'utf8')));
    expect(after).toEqual(before);
  });
});
