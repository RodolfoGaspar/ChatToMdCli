import type { Page } from 'playwright-core';
import type { Conversation, ConversationRef, Extractor, ListContext } from '../types.js';
import { ChatgptClient, type RawResponse } from './api.js';
import { conversationUrl, ORIGIN, parseConversation, parseConversationUrl, parseListItem } from './parse.js';

const HOME = `${ORIGIN}/`;
/** Pausa entre as páginas da listagem quando o sync não passa a dele (ex.: testes). */
const PAGE_DELAY_MS: [number, number] = [2000, 5000];

/** Garante que a página está no chatgpt.com, para o fetch ir com os cookies da sessão. */
async function ensureOrigin(page: Page): Promise<void> {
  let current: URL | undefined;
  try {
    current = new URL(page.url());
  } catch {
    current = undefined;
  }
  if (current?.origin !== ORIGIN) await page.goto(HOME, { waitUntil: 'domcontentloaded' });
}

function requestFor(page: Page) {
  return async (path: string, token?: string): Promise<RawResponse> => {
    await ensureOrigin(page);
    return page.evaluate(
      async ({ path, token }) => {
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (token) headers.Authorization = `Bearer ${token}`;
        const r = await fetch(path, { credentials: 'include', headers });
        let body: unknown;
        try {
          body = await r.json();
        } catch {
          body = undefined;
        }
        const retry = Number(r.headers.get('retry-after'));
        return { status: r.status, body, retryAfter: Number.isFinite(retry) && retry > 0 ? retry : undefined };
      },
      { path, token },
    );
  };
}

// Um cliente por página; cada execução do chat2md é um processo novo, então o token é sempre novo.
const clients = new WeakMap<Page, ChatgptClient>();

function clientFor(page: Page): ChatgptClient {
  let client = clients.get(page);
  if (!client) {
    client = new ChatgptClient({
      request: requestFor(page),
      sleep: (ms) => page.waitForTimeout(ms),
      pageDelay: () => PAGE_DELAY_MS[0] + Math.floor(Math.random() * (PAGE_DELAY_MS[1] - PAGE_DELAY_MS[0] + 1)),
    });
    clients.set(page, client);
  }
  return client;
}

export const chatgpt: Extractor = {
  platform: 'chatgpt',
  home: HOME,

  async isLoggedIn(page: Page): Promise<boolean> {
    // Sempre pede um token novo no começo da execução.
    return (await clientFor(page).refreshToken()) !== undefined;
  },

  async *listConversations(page: Page, limit: number, ctx?: ListContext): AsyncIterable<ConversationRef> {
    for await (const item of clientFor(page).listConversations(limit, ctx?.pause)) yield parseListItem(item);
  },

  async fetchConversation(page: Page, ref: ConversationRef): Promise<Conversation> {
    const id = parseConversationUrl(ref.url) ?? ref.id;
    const api = await clientFor(page).getConversation(id);
    return parseConversation(api, { ...ref, id, url: conversationUrl(id) });
  },
};
