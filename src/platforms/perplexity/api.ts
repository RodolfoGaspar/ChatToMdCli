import type { ApiEntry, ApiListItem, ApiThread } from './parse.js';

export interface RawResponse {
  status: number;
  /** Corpo já lido como JSON; undefined se não era JSON (ex.: página do Cloudflare). */
  body: unknown;
}

/** Requisição no domínio do Perplexity, de dentro da página logada. */
export type RawRequest = (path: string, init?: { method: 'POST'; json: unknown }) => Promise<RawResponse>;

export class PerplexityApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Parâmetros que a própria página manda (versão da API e cliente). */
const COMMON = 'version=2.18&source=default';
export const LIST_PAGE_SIZE = 20;
export const THREAD_PAGE_SIZE = 20;
/** Uma conversa com mais páginas que isso é marcada como truncada. */
const MAX_THREAD_PAGES = 50;
/** Esperas depois de um 429, em ms. */
export const BACKOFF_MS = [30_000, 60_000, 120_000];

// Tipos de bloco que o cliente diz entender. A lista da página (com answer_tabs,
// workflow_steps etc.) faz a API trocar o markdown_block da resposta por blocos de
// abas e de fluxo; com esta, a resposta vem em markdown_block e as fontes em
// web_result_block (conferido em dezembro de 2026).
const BLOCK_USE_CASES = ['answer_modes', 'media_items', 'inline_entity_cards', 'preserve_latex', 'inline_claims', 'diff_blocks'];

export function listPath(): string {
  return `/rest/thread/list_ask_threads?${COMMON}`;
}

export function threadPath(slug: string, offset: number): string {
  const qs = new URLSearchParams({
    with_parent_info: 'true',
    with_schematized_response: 'true',
    limit: String(THREAD_PAGE_SIZE),
    offset: String(offset),
    from_first: 'true',
  });
  for (const use of BLOCK_USE_CASES) qs.append('supported_block_use_cases', use);
  return `/rest/thread/${encodeURIComponent(slug)}?${COMMON}&${qs}`;
}

export interface ClientOptions {
  request: RawRequest;
  sleep: (ms: number) => Promise<void>;
  backoffMs?: readonly number[];
}

export class PerplexityClient {
  private readonly backoff: readonly number[];

  constructor(private readonly opts: ClientOptions) {
    this.backoff = opts.backoffMs ?? BACKOFF_MS;
  }

  private async call<T>(path: string, init?: { method: 'POST'; json: unknown }): Promise<T> {
    const where = path.split('?')[0];
    for (let attempt = 0; ; attempt++) {
      const r = await this.opts.request(path, init);
      if (r.status === 429) {
        const wait = this.backoff[attempt];
        if (wait === undefined) {
          throw new PerplexityApiError('limite de requisições (429) mesmo depois de esperar; tente mais tarde', 429);
        }
        await this.opts.sleep(wait);
        continue;
      }
      if (r.status === 401 || r.status === 403) {
        throw new PerplexityApiError('sessão expirada: relogar com chat2md login', r.status);
      }
      if (r.status === 404) throw new PerplexityApiError(`conversa não encontrada (apagada?) em ${where}`, 404);
      if (r.status !== 200) throw new PerplexityApiError(`HTTP ${r.status} em ${where}`, r.status);
      if (r.body === undefined) {
        throw new PerplexityApiError(`resposta sem JSON em ${where} (página de verificação do Cloudflare?)`, r.status);
      }
      return r.body as T;
    }
  }

  /** true se `/api/auth/session` traz um usuário. */
  async isLoggedIn(): Promise<boolean> {
    const r = await this.opts.request('/api/auth/session');
    const user = (r.body as { user?: { id?: unknown } } | undefined)?.user;
    return r.status === 200 && typeof user?.id === 'string' && user.id !== '';
  }

  /** Conversas da mais recente para a mais antiga. `pause` roda entre as páginas. */
  async *listThreads(limit: number, pause: () => Promise<void>): AsyncGenerator<ApiListItem> {
    let offset = 0;
    let yielded = 0;
    while (yielded < limit) {
      if (offset > 0) await pause();
      const items = await this.call<ApiListItem[]>(listPath(), {
        method: 'POST',
        json: { limit: LIST_PAGE_SIZE, ascending: false, offset, search_term: '' },
      });
      if (!Array.isArray(items)) throw new PerplexityApiError('listagem em formato inesperado', 200);
      for (const item of items) {
        if (yielded >= limit) return;
        yielded++;
        yield item;
      }
      offset += items.length;
      if (items.length < LIST_PAGE_SIZE) return;
    }
  }

  /**
   * A thread inteira, juntando as páginas de entries. `truncated` indica que a
   * API ainda dizia ter mais páginas quando a leitura parou.
   */
  async getThread(slug: string, pause: () => Promise<void>): Promise<{ thread: ApiThread; truncated: boolean }> {
    const entries: ApiEntry[] = [];
    let first: ApiThread | undefined;
    for (let page = 0; page < MAX_THREAD_PAGES; page++) {
      if (page > 0) await pause();
      const t = await this.call<ApiThread>(threadPath(slug, entries.length));
      first ??= t;
      const got = t.entries ?? [];
      entries.push(...got);
      if (!t.has_next_page) return { thread: { ...first, entries }, truncated: false };
      if (got.length === 0) break;
    }
    return { thread: { ...(first ?? {}), entries }, truncated: true };
  }
}
