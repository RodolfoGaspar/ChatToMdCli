import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { ChatgptApiError, ChatgptClient, type RawResponse } from '../src/platforms/chatgpt/api.js';
import {
  activeBranch,
  parseConversation,
  parseConversationUrl,
  parseListItem,
  resolveCitations,
  toIso,
  type ApiConversation,
  type ApiListPage,
} from '../src/platforms/chatgpt/parse.js';
import { renderNote } from '../src/writer.js';

const fixture = async <T = ApiConversation>(name: string): Promise<T> =>
  JSON.parse(await readFile(new URL(`./fixtures/chatgpt/${name}.json`, import.meta.url), 'utf8')) as T;

const ref = (id: string) => ({ id, url: `https://chatgpt.com/c/${id}` });

describe('chatgpt: conversa ramificada', () => {
  it('exporta só o ramo ativo, sem sistema, raciocínio, ocultas e vazias', async () => {
    const api = await fixture('ramificada');
    const conv = parseConversation(api, ref('6a1f0c2e-0000-4000-8000-00000000a001'));
    expect(conv.title).toBe('Receita de bolo de caneca');
    expect(conv.messages).toEqual([
      {
        role: 'user',
        markdown: 'Como faço um bolo de caneca? Segue a foto da minha caneca.\n\n![imagem enviada]()',
        createdAt: expect.any(String),
      },
      {
        role: 'assistant',
        markdown: 'Misture **4 colheres** de farinha, 2 de açúcar e 1 ovo.\n\n- Leve ao micro-ondas por 90 s.',
        createdAt: expect.any(String),
        model: 'gpt-ficticio-5-mini',
      },
      { role: 'user', markdown: 'E se eu não tiver ovo?', createdAt: expect.any(String) },
      {
        role: 'assistant',
        markdown: 'Troque o ovo por 3 colheres de iogurte.',
        createdAt: expect.any(String),
        model: 'gpt-ficticio-6',
      },
    ]);
    expect(JSON.stringify(conv)).not.toContain('ramo antigo');
  });

  it('converte as datas Unix e usa o modelo da última resposta, não o "auto"', async () => {
    const api = await fixture('ramificada');
    const conv = parseConversation(api, ref(api.conversation_id as string));
    expect(conv.createdAt).toBe('2025-12-15T12:00:00.123Z');
    expect(conv.updatedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    expect(conv.messages[0]?.createdAt).toBe(new Date(Math.round((1765800000.123456 + 37.5) * 1000)).toISOString());
    expect(conv.model).toBe('gpt-ficticio-6');
  });

  it('prefere o update_time da listagem, que é o que o sync compara', async () => {
    const api = await fixture('ramificada');
    const conv = parseConversation(api, { ...ref('x'), updatedAt: '2026-12-16T08:30:15.654Z' });
    expect(conv.updatedAt).toBe('2026-12-16T08:30:15.654Z');
  });

  it('para no começo se current_node tiver ciclo ou nó ausente', () => {
    const api: ApiConversation = {
      current_node: 'b',
      mapping: { a: { id: 'a', parent: 'b' }, b: { id: 'b', parent: 'a' } },
    };
    expect(activeBranch(api).map((n) => n.id)).toEqual(['a', 'b']);
    expect(activeBranch({ current_node: 'z', mapping: {} })).toEqual([]);
  });
});

describe('chatgpt: busca na web', () => {
  it('troca as citações pelas URLs e não deixa marcadores crus', async () => {
    const api = await fixture('busca-web');
    const conv = parseConversation(api, ref(api.conversation_id as string));
    expect(conv.messages).toHaveLength(2);
    const answer = conv.messages[1]?.markdown ?? '';
    expect(answer).toBe(
      [
        'A ponte mais antiga de Lisboa Fictícia foi inaugurada em 1901 ([Pontes históricas](https://example.com/pontes)). ' +
          'Ela foi reformada duas vezes ([example.org](https://www.example.org/reforma), [Jornal Fictício](https://news.example.net/ponte)).',
        'Um dado antigo sem referência e um marcador solto.',
        'Use `a . b` no código: o espaço antes do ponto é do texto.',
        'Quer que eu monte um roteiro de 3 dias?',
      ].join('\n\n'),
    );
    expect(answer).not.toMatch(/[\ue200-\ue2ff]|cite|turn\d|【/);
  });

  it('remove marcadores sem referência e mantém o texto em volta', () => {
    expect(resolveCitations('Fim da frase \ue200cite\ue202turn0search3\ue201.')).toBe('Fim da frase.');
    expect(resolveCitations('Veja \ue200entity\ue202["x","Nome",""]\ue201 hoje')).toBe('Veja Nome hoje');
    expect(resolveCitations('Texto normal , sem marcador.')).toBe('Texto normal , sem marcador.');
  });

  it('ignora a chamada da ferramenta de busca e o resultado oculto', async () => {
    const api = await fixture('busca-web');
    const md = parseConversation(api, ref('x')).messages.map((m) => m.markdown).join('\n');
    expect(md).not.toContain('search_query');
    expect(md).not.toContain('resultados da busca');
  });
});

describe('chatgpt: análise de dados', () => {
  it('mostra o código e a saída como blocos, e as imagens como marcador', async () => {
    const api = await fixture('analise-dados');
    const conv = parseConversation(api, ref(api.conversation_id as string));
    expect(conv.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(conv.messages[1]?.markdown).toBe(
      [
        'Vou carregar o arquivo.',
        '```python\nimport pandas as pd\ndf = pd.read_csv("vendas.csv")\ndf["vendas"].mean()\n```',
        '```python\nprint(df["vendas"].sum())\n```',
        '```\n170\n```',
        '![imagem gerada]()',
        'A média é **42,5** e a soma é 170.',
      ].join('\n\n'),
    );
    expect(conv.messages[1]?.markdown).not.toContain('/mnt/data');
    expect(conv.messages[1]?.markdown).not.toContain('falha fictícia');
    expect(conv.model).toBe('gpt-ficticio-4o');
  });

  it('põe o modelo no frontmatter', async () => {
    const api = await fixture('analise-dados');
    const conv = parseConversation(api, ref(api.conversation_id as string));
    const note = renderNote({ platform: 'chatgpt', conv, exportedAt: new Date('2026-12-20T12:00:00Z') });
    expect(note).toContain('model: "gpt-ficticio-4o"');
    expect(note).toContain('platform: "chatgpt"');
    expect(note).toContain('## 🤖 ChatGPT');
  });

  it('usa default_model_slug quando nenhuma resposta informa o modelo', () => {
    const conv = parseConversation(
      { current_node: 'a', default_model_slug: 'gpt-padrao', mapping: { a: { id: 'a', parent: null, message: { id: 'a', author: { role: 'assistant' }, content: { content_type: 'text', parts: ['oi'] }, metadata: { model_slug: 'auto' } } } } },
      ref('x'),
    );
    expect(conv.model).toBe('gpt-padrao');
  });

  it('pega o modelo da chamada de ferramenta quando a resposta é só a imagem gerada', () => {
    const conv = parseConversation(
      {
        current_node: 'img',
        mapping: {
          u: { id: 'u', parent: null, message: { id: 'u', author: { role: 'user' }, content: { content_type: 'text', parts: ['desenhe um gato fictício'] } } },
          call: { id: 'call', parent: 'u', message: { id: 'call', author: { role: 'assistant' }, recipient: 'xk3f9.ferramenta', content: { content_type: 'code', language: 'json', text: '{"prompt":"gato"}' }, metadata: { model_slug: 'gpt-imagem' } } },
          img: { id: 'img', parent: 'call', message: { id: 'img', author: { role: 'tool', name: 'xk3f9.ferramenta' }, content: { content_type: 'multimodal_text', parts: [{ content_type: 'image_asset_pointer', asset_pointer: 'sediment://x' }] } } },
        },
      },
      ref('x'),
    );
    expect(conv.messages.map((m) => m.markdown)).toEqual(['desenhe um gato fictício', '![imagem gerada]()']);
    expect(conv.model).toBe('gpt-imagem');
  });

  it('cerca o código com mais crases do que as que ele contém', () => {
    const conv = parseConversation(
      { current_node: 'a', mapping: { a: { id: 'a', parent: null, message: { id: 'a', author: { role: 'assistant' }, content: { content_type: 'code', language: 'python', text: 's = """```"""' } } } } },
      ref('x'),
    );
    expect(conv.messages[0]?.markdown).toBe('````python\ns = """```"""\n````');
  });
});

describe('chatgpt: listagem e URLs', () => {
  it('converte os itens da listagem', async () => {
    const page = await fixture<ApiListPage>('listagem');
    const refs = (page.items ?? []).map(parseListItem);
    expect(refs[0]).toEqual({
      id: '6a1f0c2e-0000-4000-8000-00000000c003',
      url: 'https://chatgpt.com/c/6a1f0c2e-0000-4000-8000-00000000c003',
      title: 'Média de vendas fictícias',
      updatedAt: '2026-12-16T08:30:15.654Z',
    });
    expect(refs[1]?.pinned).toBe(true);
  });

  it('tira o id de URLs de conversa, projeto e GPT', () => {
    expect(parseConversationUrl('https://chatgpt.com/c/6a1f0c2e-0000-4000-8000-00000000c003')).toBe('6a1f0c2e-0000-4000-8000-00000000c003');
    expect(parseConversationUrl('https://chatgpt.com/g/g-p-abc123-projeto/c/6a1f0c2e-aaaa')).toBe('6a1f0c2e-aaaa');
    expect(parseConversationUrl('https://chatgpt.com/')).toBeUndefined();
  });

  it('converte datas Unix e ISO', () => {
    expect(toIso(1765800000.5)).toBe('2025-12-15T12:00:00.500Z');
    expect(toIso('2026-12-16T08:30:15.654321Z')).toBe('2026-12-16T08:30:15.654Z');
    expect(toIso(null)).toBeUndefined();
    expect(toIso('não é data')).toBeUndefined();
  });
});

/** Servidor fictício: responde conforme a fila de respostas de cada caminho. */
function fakeServer(routes: Record<string, RawResponse[]>) {
  const calls: { path: string; token?: string }[] = [];
  const sleeps: number[] = [];
  let tokens = 0;
  const request = async (path: string, token?: string): Promise<RawResponse> => {
    calls.push({ path, token });
    if (path === '/api/auth/session') {
      const queued = routes[path]?.shift();
      return queued ?? { status: 200, body: { accessToken: `token-${++tokens}` } };
    }
    const key = Object.keys(routes).find((k) => path.startsWith(k));
    const r = key ? routes[key]?.shift() : undefined;
    return r ?? { status: 404, body: {} };
  };
  const client = new ChatgptClient({
    request,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    pageDelay: () => 1234,
    backoffMs: [10, 20, 40],
  });
  return { client, calls, sleeps };
}

describe('chatgpt: cliente da API', () => {
  it('pede token e manda no Authorization', async () => {
    const { client, calls } = fakeServer({ '/backend-api/conversation/': [{ status: 200, body: { mapping: {} } }] });
    await client.getConversation('abc');
    expect(calls).toEqual([
      { path: '/api/auth/session', token: undefined },
      { path: '/backend-api/conversation/abc', token: 'token-1' },
    ]);
  });

  it('em caso de 401, pede um token novo uma vez e repete', async () => {
    const { client, calls } = fakeServer({
      '/backend-api/conversation/': [
        { status: 401, body: {} },
        { status: 200, body: { mapping: {} } },
      ],
    });
    await client.getConversation('abc');
    expect(calls.map((c) => c.token ?? 'sessão')).toEqual(['sessão', 'token-1', 'sessão', 'token-2']);
  });

  it('desiste se o 401 continuar depois do token novo', async () => {
    const { client, calls } = fakeServer({
      '/backend-api/conversation/': [
        { status: 401, body: {} },
        { status: 401, body: {} },
      ],
    });
    await expect(client.getConversation('abc')).rejects.toThrow(/relogar/);
    expect(calls.filter((c) => c.path === '/api/auth/session')).toHaveLength(2);
  });

  it('sem sessão, isLoggedIn falha', async () => {
    const { client } = fakeServer({ '/api/auth/session': [{ status: 200, body: {} }] });
    expect(await client.refreshToken()).toBeUndefined();
  });

  it('em caso de 429, espera (Retry-After ou backoff) e tenta de novo', async () => {
    const { client, sleeps } = fakeServer({
      '/backend-api/conversation/': [
        { status: 429, body: {}, retryAfter: 7 },
        { status: 429, body: {} },
        { status: 200, body: { mapping: {} } },
      ],
    });
    await client.getConversation('abc');
    expect(sleeps).toEqual([7000, 20]);
  });

  it('desiste depois de 429 em sequência', async () => {
    const r429 = { status: 429, body: {} };
    const { client, sleeps } = fakeServer({ '/backend-api/conversation/': [r429, r429, r429, r429, r429] });
    await expect(client.getConversation('abc')).rejects.toBeInstanceOf(ChatgptApiError);
    expect(sleeps).toEqual([10, 20, 40]);
  });

  it('resposta sem JSON (Cloudflare) vira erro claro', async () => {
    const { client } = fakeServer({ '/backend-api/conversation/': [{ status: 200, body: undefined }] });
    await expect(client.getConversation('abc')).rejects.toThrow(/sem JSON/);
  });

  it('pagina a listagem com pausa entre as páginas e respeita o limite', async () => {
    const item = (i: number) => ({ id: `id-${i}`, update_time: '2026-12-01T00:00:00Z' });
    const page1 = Array.from({ length: 28 }, (_, i) => item(i));
    const page2 = [item(28), item(29)];
    const { client, calls, sleeps } = fakeServer({
      '/backend-api/conversations?': [
        { status: 200, body: { items: page1, total: 30 } },
        { status: 200, body: { items: page2, total: 30 } },
      ],
    });
    const ids: string[] = [];
    for await (const it of client.listConversations(100)) ids.push(it.id);
    expect(ids).toHaveLength(30);
    expect(sleeps).toEqual([1234]);
    const listCalls = calls.filter((c) => c.path.startsWith('/backend-api/conversations?')).map((c) => new URL(c.path, 'https://x').searchParams);
    expect(listCalls.map((p) => p.get('offset'))).toEqual(['0', '28']);
    expect(listCalls[0]?.get('order')).toBe('updated');
    expect(listCalls[0]?.get('hide_snorlax')).toBe('false');

    // Com a pausa do sync (delayMs), ela substitui a pausa padrão.
    let pauses = 0;
    const { client: c3, sleeps: sleeps3 } = fakeServer({
      '/backend-api/conversations?': [
        { status: 200, body: { items: page1, total: 30 } },
        { status: 200, body: { items: page2, total: 30 } },
      ],
    });
    for await (const _ of c3.listConversations(100, async () => void pauses++));
    expect(pauses).toBe(1);
    expect(sleeps3).toEqual([]);

    const few: string[] = [];
    const { client: c2, calls: calls2 } = fakeServer({ '/backend-api/conversations?': [{ status: 200, body: { items: page1, total: 30 } }] });
    for await (const it of c2.listConversations(3)) few.push(it.id);
    expect(few).toEqual(['id-0', 'id-1', 'id-2']);
    expect(calls2.filter((c) => c.path.startsWith('/backend-api/conversations?'))).toHaveLength(1);
  });
});
