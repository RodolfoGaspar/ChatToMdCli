import type { Page } from 'playwright-core';
import type { Conversation, ConversationRef, Extractor, ListContext } from '../types.js';
import { PerplexityClient, type RawRequest, type RawResponse } from './api.js';
import { conversationUrl, ORIGIN, parseConversationUrl, parseListItem, parseThread } from './parse.js';

const HOME = `${ORIGIN}/library`;
/** Pausa entre páginas de uma mesma conversa ou da lista, quando o sync não passa a dele. */
const PAGE_DELAY_MS: [number, number] = [2000, 5000];
/** Tentativas enquanto o Cloudflare ainda está verificando o navegador. */
const SESSION_ATTEMPTS = 4;

async function ensureOrigin(page: Page): Promise<void> {
  let current: URL | undefined;
  try {
    current = new URL(page.url());
  } catch {
    current = undefined;
  }
  if (current?.origin !== ORIGIN) await page.goto(HOME, { waitUntil: 'domcontentloaded' });
}

/** Chama a API de dentro da página logada (mesma origem, cookies da sessão). */
function requestFor(page: Page): RawRequest {
  return async (path, init) => {
    await ensureOrigin(page);
    return page.evaluate(
      async ({ path, init }): Promise<RawResponse> => {
        const headers: Record<string, string> = { accept: 'application/json' };
        if (init) headers['content-type'] = 'application/json';
        const r = await fetch(path, {
          method: init?.method ?? 'GET',
          credentials: 'include',
          headers,
          body: init ? JSON.stringify(init.json) : undefined,
        });
        let body: unknown;
        try {
          body = await r.json();
        } catch {
          body = undefined;
        }
        return { status: r.status, body };
      },
      { path, init },
    );
  };
}

function randomDelay(): number {
  return PAGE_DELAY_MS[0] + Math.floor(Math.random() * (PAGE_DELAY_MS[1] - PAGE_DELAY_MS[0] + 1));
}

export interface ExtractorOptions {
  /** Acesso à API; nos testes, um servidor falso. */
  makeRequest?: (page: Page) => RawRequest;
  sleep?: (page: Page, ms: number) => Promise<void>;
}

/** Extrator do Perplexity pela API interna (`/rest/thread/...`). */
export function createPerplexityExtractor(opts: ExtractorOptions = {}): Extractor {
  const makeRequest = opts.makeRequest ?? requestFor;
  const sleep = opts.sleep ?? ((page: Page, ms: number) => page.waitForTimeout(ms));
  const clients = new WeakMap<Page, PerplexityClient>();

  function clientFor(page: Page): PerplexityClient {
    let client = clients.get(page);
    if (!client) {
      client = new PerplexityClient({ request: makeRequest(page), sleep: (ms) => sleep(page, ms) });
      clients.set(page, client);
    }
    return client;
  }

  return {
    platform: 'perplexity',
    home: HOME,

    async isLoggedIn(page) {
      for (let attempt = 0; attempt < SESSION_ATTEMPTS; attempt++) {
        if (attempt > 0) await sleep(page, 3000);
        if (await clientFor(page).isLoggedIn()) return true;
      }
      return false;
    },

    async *listConversations(page, limit, ctx?: ListContext): AsyncIterable<ConversationRef> {
      const pause = ctx?.pause ?? (() => sleep(page, randomDelay()));
      for await (const item of clientFor(page).listThreads(limit, pause)) {
        const ref = parseListItem(item);
        if (ref) yield ref;
      }
    },

    async fetchConversation(page, ref): Promise<Conversation> {
      const slug = parseConversationUrl(ref.url) ?? ref.id;
      const { thread, truncated } = await clientFor(page).getThread(slug, () => sleep(page, randomDelay()));
      return parseThread(thread, { ref: { ...ref, id: slug, url: conversationUrl(slug) }, truncated });
    },
  };
}

export const perplexity = createPerplexityExtractor();
