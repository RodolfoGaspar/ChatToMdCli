import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { silentLog } from '../src/log.js';
import {
  activeBranch,
  ApiError,
  listSummaries,
  parseConversation,
  parseConversationId,
  pickOrganization,
  summarizeTool,
  type ApiGet,
  type ClaudeConversation,
  type ClaudeConversationSummary,
} from '../src/platforms/claude/api.js';
import { createClaudeExtractor } from '../src/platforms/claude/index.js';
import { emptyState } from '../src/state.js';
import { syncPlatform } from '../src/sync.js';
import { renderNote } from '../src/writer.js';
import { tempDir } from './helpers.js';

const fixture = async (name: string): Promise<ClaudeConversation> =>
  JSON.parse(await readFile(new URL(`./fixtures/claude/${name}.json`, import.meta.url), 'utf8')) as ClaudeConversation;

const ORG = 'dddddddd-0000-4000-8000-00000000000d';
const page = { url: () => 'https://claude.ai/new' } as unknown as Page;

describe('claude: ramo ativo', () => {
  it('exporta só o ramo da mensagem editada, na ordem', async () => {
    const conv = parseConversation(await fixture('ramificada'));
    expect(conv.messages.map((m) => [m.role, m.markdown])).toEqual([
      ['user', 'Quanto fermento vai num pão de 500 g de farinha?'],
      ['assistant', 'Use **10 g** de fermento seco.'],
      ['user', 'E com fermento fresco, quanto vai?'],
      ['assistant', expect.stringContaining('| Fresco | 30 g |')],
    ]);
    const all = conv.messages.map((m) => m.markdown).join('\n');
    expect(all).not.toContain('ramo abandonado');
    expect(all).not.toContain('versão original');
    expect(all).not.toContain('Raciocínio fictício');
  });

  it('sem folha conhecida, parte da última mensagem pelo índice', async () => {
    const raw = await fixture('ramificada');
    raw.current_leaf_message_uuid = null;
    expect(activeBranch(raw).map((m) => m.index)).toEqual([0, 1, 4, 5]);
  });

  it('não entra em laço se os pais formarem um ciclo', () => {
    const raw: ClaudeConversation = {
      uuid: 'x',
      current_leaf_message_uuid: 'b',
      chat_messages: [
        { uuid: 'a', parent_message_uuid: 'b', sender: 'human', content: [] },
        { uuid: 'b', parent_message_uuid: 'a', sender: 'assistant', content: [] },
      ],
    };
    expect(activeBranch(raw).map((m) => m.uuid)).toEqual(['a', 'b']);
  });

  it('traz título, datas e modelo da API', async () => {
    const conv = parseConversation(await fixture('ramificada'));
    expect(conv).toMatchObject({
      id: 'aaaaaaaa-1111-4111-8111-000000000001',
      url: 'https://claude.ai/chat/aaaaaaaa-1111-4111-8111-000000000001',
      title: 'Receita de pão fictícia',
      createdAt: '2026-11-02T13:00:00.000000Z',
      updatedAt: '2026-11-02T13:20:00.000000Z',
      model: 'modelo-ficticio',
    });
    expect(conv.project).toBeUndefined();
  });
});

describe('claude: ferramentas e anexos', () => {
  it('cada ferramenta vira uma linha; resultado e raciocínio ficam de fora', async () => {
    const conv = parseConversation(await fixture('busca-na-web'));
    expect(conv.messages).toHaveLength(2);
    expect(conv.messages[0]?.markdown).toBe('Vai chover amanhã em Cidade Exemplo?\n\n> 📎 ceu-ficticio.png');
    expect(conv.messages[1]?.markdown).toBe(
      [
        '> 🔧 Pesquisou na web: "previsão do tempo Cidade Exemplo amanhã"',
        '> 🔧 Abriu a página: https://example.invalid/previsao (falhou)',
        'Sim, a previsão indica **chuva fraca** à tarde.',
        '> 🔧 mcp__exemplo__consultar: Consultando o serviço fictício',
        'Leve um guarda-chuva.',
      ].join('\n\n'),
    );
    const all = conv.messages.map((m) => m.markdown).join('\n');
    expect(all).not.toContain('Resultado fictício');
    expect(all).not.toContain('Pensamento fictício');
  });

  it('resume ferramentas conhecidas e desconhecidas', () => {
    expect(summarizeTool({ type: 'tool_use', name: 'web_search', input: { query: 'a\nb' } })).toBe('Pesquisou na web: "a b"');
    expect(summarizeTool({ type: 'tool_use', name: 'artifacts', input: { title: 'Gráfico' } })).toBe('Artefato: "Gráfico"');
    expect(summarizeTool({ type: 'tool_use', name: 'Bash', input: {} })).toBe('Usou Bash');
  });

  it('anexos entram só pelo nome, sem o conteúdo extraído', async () => {
    const conv = parseConversation(await fixture('projeto'));
    expect(conv.messages[0]?.markdown).toContain('> 📎 relatorio-ficticio.pdf\n\n> 📎 planilha-ficticia.xlsx');
    expect(conv.messages[0]?.markdown).not.toContain('Conteúdo fictício extraído');
  });

  it('sem nome, o título sai da primeira pergunta', async () => {
    const conv = parseConversation(await fixture('projeto'));
    expect(conv.title).toBe('Resuma o relatório anexo em três tópicos, por favor, de form…');
  });

  it('recusa uma resposta com formato desconhecido', () => {
    expect(() => parseConversation({ uuid: 'x' })).toThrow(/formato da API/);
  });
});

describe('claude: ids e organização', () => {
  it('lê o id da URL ou do próprio uuid', () => {
    const id = 'aaaaaaaa-1111-4111-8111-000000000001';
    expect(parseConversationId(`https://claude.ai/chat/${id}`)).toBe(id);
    expect(parseConversationId(id.toUpperCase())).toBe(id);
    expect(parseConversationId('https://example.invalid/chat/' + id)).toBeUndefined();
    expect(parseConversationId('https://claude.ai/project/' + id)).toBeUndefined();
  });

  it('escolhe a organização que pode conversar', () => {
    expect(pickOrganization([{ uuid: 'api', capabilities: ['api'] }, { uuid: ORG, capabilities: ['chat'] }])).toBe(ORG);
    expect(() => pickOrganization([])).toThrow(/nenhuma organização/);
  });
});

/** Conversas fictícias da mais recente para a mais antiga. */
function summaries(n: number): ClaudeConversationSummary[] {
  return Array.from({ length: n }, (_, i) => ({
    uuid: `eeeeeeee-0000-4000-8000-${String(i).padStart(12, '0')}`,
    name: `Conversa fictícia ${i}`,
    created_at: '2026-10-01T00:00:00Z',
    updated_at: new Date(Date.UTC(2026, 11, 1) - i * 60_000).toISOString(),
    model: 'modelo-ficticio',
    project_uuid: i === 1 ? 'cccccccc-9999-4999-8999-000000000009' : null,
    project: i === 1 ? { uuid: 'cccccccc-9999-4999-8999-000000000009', name: 'Projeto fictício' } : null,
  }));
}

/** API fictícia em memória, que registra os caminhos pedidos. */
function fakeApi(list: ClaudeConversationSummary[], opts: { status?: number } = {}) {
  const calls: string[] = [];
  const get: ApiGet = async (p) => {
    calls.push(p);
    if (opts.status) throw new ApiError(opts.status, p);
    if (p === '/api/organizations') return [{ uuid: ORG, name: 'Org fictícia', capabilities: ['chat'] }];
    const u = new URL(p, 'https://claude.ai');
    if (u.pathname.endsWith('/chat_conversations')) {
      const limit = Number(u.searchParams.get('limit'));
      const offset = Number(u.searchParams.get('offset'));
      return list.slice(offset, offset + limit);
    }
    const proj = u.pathname.match(/\/projects\/([^/]+)$/)?.[1];
    if (proj) return { uuid: proj, name: 'Projeto pela API' };
    const id = u.pathname.split('/').pop() ?? '';
    const s = list.find((c) => c.uuid === id);
    if (!s) throw new ApiError(404, p);
    return {
      ...s,
      project: undefined,
      current_leaf_message_uuid: `${id.slice(0, -1)}b`,
      chat_messages: [
        { uuid: `${id.slice(0, -1)}a`, parent_message_uuid: '00000000-0000-4000-8000-000000000000', sender: 'human', content: [{ type: 'text', text: 'Pergunta fictícia' }] },
        { uuid: `${id.slice(0, -1)}b`, parent_message_uuid: `${id.slice(0, -1)}a`, sender: 'assistant', content: [{ type: 'text', text: `Resposta fictícia de ${s.name}` }] },
      ],
    };
  };
  return { get, calls };
}

describe('claude: listagem', () => {
  it('pagina por offset com pausa entre as páginas e para na página curta', async () => {
    const { get, calls } = fakeApi(summaries(120));
    let pauses = 0;
    const got: string[] = [];
    for await (const c of listSummaries(get, ORG, Number.POSITIVE_INFINITY, async () => void pauses++)) got.push(c.uuid);
    expect(got).toHaveLength(120);
    expect(calls.map((c) => new URL(c, 'https://x.invalid').search)).toEqual([
      '?limit=50&offset=0',
      '?limit=50&offset=50',
      '?limit=50&offset=100',
    ]);
    expect(pauses).toBe(2);
  });

  it('respeita o limite pedido', async () => {
    const { get, calls } = fakeApi(summaries(120));
    const got: string[] = [];
    for await (const c of listSummaries(get, ORG, 13)) got.push(c.uuid);
    expect(got).toHaveLength(13);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('limit=13&offset=0');
  });
});

describe('claude: extrator', () => {
  it('isLoggedIn é falso com 401/403 e verdadeiro com organização', async () => {
    expect(await createClaudeExtractor(() => fakeApi([], { status: 403 }).get).isLoggedIn(page)).toBe(false);
    expect(await createClaudeExtractor(() => fakeApi([]).get).isLoggedIn(page)).toBe(true);
    await expect(createClaudeExtractor(() => fakeApi([], { status: 500 }).get).isLoggedIn(page)).rejects.toThrow(/HTTP 500/);
  });

  it('põe o projeto da listagem no frontmatter, sem pedir o projeto à API', async () => {
    const { get, calls } = fakeApi(summaries(3));
    const ex = createClaudeExtractor(() => get);
    const refs = [];
    for await (const r of ex.listConversations(page, 3)) refs.push(r);
    const conv = await ex.fetchConversation(page, refs[1]!);
    expect(conv.project).toBe('Projeto fictício');
    expect(calls.some((c) => c.includes('/projects/'))).toBe(false);
    const note = renderNote({ platform: 'claude', conv, exportedAt: new Date('2026-12-18T12:00:00Z') });
    expect(note).toContain('project: "Projeto fictício"');
    expect(note).toContain('## 🤖 Claude');
  });

  it('no check (sem listagem), busca o nome do projeto pela API', async () => {
    const list = summaries(3);
    const { get } = fakeApi(list);
    const conv = await createClaudeExtractor(() => get).fetchConversation(page, {
      id: list[1]!.uuid,
      url: `https://claude.ai/chat/${list[1]!.uuid}`,
    });
    expect(conv.project).toBe('Projeto pela API');
  });

  it('recusa URL que não é de conversa do Claude', async () => {
    const ex = createClaudeExtractor(() => fakeApi([]).get);
    await expect(ex.fetchConversation(page, { id: 'abc', url: 'https://example.invalid/abc' })).rejects.toThrow(/não é a URL/);
  });
});

describe('claude: sync incremental', () => {
  it('na segunda execução para depois de 5 sem mudança, sem abrir nenhuma', async () => {
    const vault = await tempDir();
    const config = parseConfig({ vaultPath: vault, maxPerRun: 50, delayMs: [10, 20] }, { LOCALAPPDATA: vault });
    const state = emptyState();
    const list = summaries(8);
    const sleeps: number[] = [];
    const run = (get: ApiGet, limit?: number) =>
      syncPlatform(
        {
          config,
          state,
          extractor: createClaudeExtractor(() => get),
          page,
          log: silentLog,
          persistState: async () => {},
          sleep: async (ms) => void sleeps.push(ms),
          random: () => 0.5,
        },
        { limit },
      );

    // --limit 3: abre 3, com a pausa de delayMs entre elas.
    expect(await run(fakeApi(list).get, 3)).toMatchObject({ exported: 3, stoppedBy: 'limit' });
    expect(sleeps).toEqual([15, 15]);
    expect(await run(fakeApi(list).get)).toMatchObject({ exported: 5, unchanged: 3, stoppedBy: 'end' });
    expect(await readdir(path.join(vault, 'AI/claude'))).toHaveLength(8);

    // Uma conversa nova no topo: exporta só ela e para nas 5 seguintes sem mudança.
    const novo = { ...list[0]!, uuid: 'ffffffff-0000-4000-8000-000000000001', name: 'Nova fictícia', updated_at: '2026-12-02T00:00:00Z' };
    const second = fakeApi([novo, ...list]);
    expect(await run(second.get)).toMatchObject({ exported: 1, unchanged: 5, stoppedBy: 'unchanged' });
    expect(second.calls.filter((c) => c.includes('?tree=True'))).toHaveLength(1);

    // Nada mudou: para depois de 5 sem abrir nenhuma conversa.
    const third = fakeApi([novo, ...list]);
    expect(await run(third.get)).toMatchObject({ exported: 0, unchanged: 5, stoppedBy: 'unchanged' });
    expect(third.calls.filter((c) => c.includes('?tree=True'))).toEqual([]);
  });

  it('regrava quando o updated_at da listagem muda', async () => {
    const vault = await tempDir();
    const config = parseConfig({ vaultPath: vault, maxPerRun: 50, delayMs: [0, 0] }, { LOCALAPPDATA: vault });
    const state = emptyState();
    const list = summaries(2);
    const deps = (get: ApiGet) => ({
      config,
      state,
      extractor: createClaudeExtractor(() => get),
      page,
      log: silentLog,
      persistState: async () => {},
      sleep: async () => {},
    });
    await syncPlatform(deps(fakeApi(list).get));
    const changed = [{ ...list[0]!, name: 'Título renomeado', updated_at: '2026-12-05T00:00:00Z' }, list[1]!];
    const r = await syncPlatform(deps(fakeApi(changed).get));
    expect(r).toMatchObject({ exported: 1, unchanged: 1 });
    expect((await readdir(path.join(vault, 'AI/claude'))).sort()).toEqual(['Conversa fictícia 1.md', 'Título renomeado.md']);
  });
});
