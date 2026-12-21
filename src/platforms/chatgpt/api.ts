import type { ApiConversation, ApiListItem, ApiListPage } from './parse.js';

export interface RawResponse {
  status: number;
  /** Corpo já lido como JSON; undefined se não era JSON (ex.: página do Cloudflare). */
  body: unknown;
  /** Cabeçalho Retry-After, em segundos, quando houver. */
  retryAfter?: number;
}

/** Faz um GET no domínio do ChatGPT, de dentro da página logada. */
export type RawRequest = (path: string, token?: string) => Promise<RawResponse>;

export class ChatgptApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export const PAGE_SIZE = 28;
/** Esperas depois de um 429, em ms, quando a resposta não traz Retry-After. */
export const BACKOFF_MS = [30_000, 60_000, 120_000];
const MAX_RETRY_AFTER_MS = 5 * 60_000;

export interface ClientOptions {
  request: RawRequest;
  sleep: (ms: number) => Promise<void>;
  /** Pausa entre as páginas da listagem, quando o sync não oferece a dele. */
  pageDelay: () => number;
  backoffMs?: readonly number[];
}

export class ChatgptClient {
  private token: string | undefined;
  private readonly backoff: readonly number[];

  constructor(private readonly opts: ClientOptions) {
    this.backoff = opts.backoffMs ?? BACKOFF_MS;
  }

  /** Pede um token novo ao /api/auth/session. Devolve undefined se não houver sessão. */
  async refreshToken(): Promise<string | undefined> {
    this.token = undefined;
    const r = await this.withBackoff(() => this.opts.request('/api/auth/session'));
    const token = (r.body as { accessToken?: unknown } | undefined)?.accessToken;
    if (r.status === 200 && typeof token === 'string' && token !== '') this.token = token;
    return this.token;
  }

  private async withBackoff(call: () => Promise<RawResponse>): Promise<RawResponse> {
    for (let attempt = 0; ; attempt++) {
      const r = await call();
      if (r.status !== 429) return r;
      const wait = r.retryAfter !== undefined ? Math.min(r.retryAfter * 1000, MAX_RETRY_AFTER_MS) : this.backoff[attempt];
      if (wait === undefined || attempt >= this.backoff.length) {
        throw new ChatgptApiError('limite de requisições (429) mesmo depois de esperar; tente mais tarde', 429);
      }
      await this.opts.sleep(wait);
    }
  }

  /** GET autenticado: token novo uma vez em caso de 401 e espera em caso de 429. */
  async get<T>(path: string): Promise<T> {
    if (!this.token && !(await this.refreshToken())) {
      throw new ChatgptApiError('sessão expirada: relogar com chat2md login', 401);
    }
    let r = await this.withBackoff(() => this.opts.request(path, this.token));
    if (r.status === 401 || r.status === 403) {
      if (await this.refreshToken()) r = await this.withBackoff(() => this.opts.request(path, this.token));
    }
    if (r.status === 401) throw new ChatgptApiError('sessão expirada: relogar com chat2md login', 401);
    if (r.status !== 200) throw new ChatgptApiError(`HTTP ${r.status} em ${path.split('?')[0]}`, r.status);
    if (r.body === undefined) throw new ChatgptApiError(`resposta sem JSON em ${path.split('?')[0]} (Cloudflare?)`, r.status);
    return r.body as T;
  }

  /**
   * Conversas da mais recente para a mais antiga, inclusive as de projetos.
   * `pause` é chamada entre as páginas (a do sync usa o `delayMs` da config).
   */
  async *listConversations(limit: number, pause?: () => Promise<void>): AsyncGenerator<ApiListItem> {
    const wait = pause ?? (() => this.opts.sleep(this.opts.pageDelay()));
    let offset = 0;
    let yielded = 0;
    while (yielded < limit) {
      if (offset > 0) await wait();
      // Os mesmos filtros que a página usa; hide_snorlax=false inclui as conversas de projetos.
      const qs = new URLSearchParams({
        offset: String(offset),
        limit: String(PAGE_SIZE),
        order: 'updated',
        is_archived: 'false',
        hide_snorlax: 'false',
      });
      const page = await this.get<ApiListPage>(`/backend-api/conversations?${qs}`);
      const items = page.items ?? [];
      for (const item of items) {
        if (yielded >= limit) return;
        yielded++;
        yield item;
      }
      offset += items.length;
      if (items.length === 0 || (typeof page.total === 'number' && offset >= page.total)) return;
    }
  }

  getConversation(id: string): Promise<ApiConversation> {
    return this.get<ApiConversation>(`/backend-api/conversation/${encodeURIComponent(id)}`);
  }
}
