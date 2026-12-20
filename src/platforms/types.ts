import type { Page } from 'playwright-core';

export const PLATFORMS = ['gemini', 'claude', 'chatgpt', 'perplexity'] as const;
export type Platform = (typeof PLATFORMS)[number];

export const PLATFORM_LABELS: Record<Platform, string> = {
  gemini: 'Gemini',
  claude: 'Claude',
  chatgpt: 'ChatGPT',
  perplexity: 'Perplexity',
};

export function isPlatform(value: string): value is Platform {
  return (PLATFORMS as readonly string[]).includes(value);
}

export interface ConversationRef {
  /** Id da conversa na plataforma. */
  id: string;
  url: string;
  title?: string;
  /** ISO 8601, quando a plataforma informa. */
  updatedAt?: string;
  /** Fixada no topo da lista, fora da ordem de recência. */
  pinned?: boolean;
}

export interface Message {
  role: 'user' | 'assistant';
  markdown: string;
  createdAt?: string;
  model?: string;
}

export interface Conversation extends ConversationRef {
  title: string;
  createdAt?: string;
  model?: string;
  /** Nome do projeto ou Gem, quando houver. */
  project?: string;
  messages: Message[];
  /** true se não foi possível carregar o histórico inteiro. */
  truncated?: boolean;
}

/** O que o sync oferece à listagem. */
export interface ListContext {
  /** Pausa aleatória de `delayMs`; chamar entre requisições de páginas da lista. */
  pause(): Promise<void>;
}

export interface Extractor {
  platform: Platform;
  /** URL inicial da plataforma. */
  home: string;
  isLoggedIn(page: Page): Promise<boolean>;
  /** Conversas da mais recente para a mais antiga. */
  listConversations(page: Page, limit: number, ctx?: ListContext): AsyncIterable<ConversationRef>;
  fetchConversation(page: Page, ref: ConversationRef): Promise<Conversation>;
}
