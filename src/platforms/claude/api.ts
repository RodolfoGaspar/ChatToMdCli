/**
 * API interna JSON do claude.ai (não documentada; conferida em dezembro de 2026).
 * Só tipos e funções puras: nada aqui abre o navegador.
 */
import type { Conversation, ConversationRef, Message } from '../types.js';

export const ORIGIN = 'https://claude.ai';
export const PAGE_SIZE = 50;
const TITLE_FROM_TEXT = 60;

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ClaudeOrganization {
  uuid: string;
  name?: string;
  capabilities?: string[];
}

export interface ClaudeProjectRef {
  uuid: string;
  name?: string;
}

/** Item de `GET /api/organizations/{org}/chat_conversations`. */
export interface ClaudeConversationSummary {
  uuid: string;
  name?: string;
  created_at?: string;
  updated_at?: string;
  model?: string | null;
  is_starred?: boolean;
  project_uuid?: string | null;
  project?: ClaudeProjectRef | null;
}

export interface ClaudeContentBlock {
  type: string;
  text?: string;
  /** tool_use */
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  /** Texto curto que a interface mostra para a ferramenta. */
  message?: string;
  /** tool_result */
  tool_use_id?: string;
  is_error?: boolean;
}

export interface ClaudeFile {
  file_name?: string;
}

export interface ClaudeMessage {
  uuid: string;
  parent_message_uuid?: string | null;
  sender: 'human' | 'assistant' | string;
  index?: number;
  created_at?: string;
  /** Campo antigo; hoje vem vazio e o texto está em `content`. */
  text?: string;
  content?: ClaudeContentBlock[];
  attachments?: ClaudeFile[];
  files?: ClaudeFile[];
}

/** `GET .../chat_conversations/{uuid}?tree=True&rendering_mode=messages&render_all_tools=true` */
export interface ClaudeConversation extends ClaudeConversationSummary {
  current_leaf_message_uuid?: string | null;
  chat_messages?: ClaudeMessage[];
}

export const organizationsPath = (): string => '/api/organizations';

export const conversationsPath = (org: string, limit: number, offset: number): string =>
  `/api/organizations/${org}/chat_conversations?limit=${limit}&offset=${offset}`;

export const conversationPath = (org: string, uuid: string): string =>
  `/api/organizations/${org}/chat_conversations/${uuid}?tree=True&rendering_mode=messages&render_all_tools=true`;

export const projectPath = (org: string, uuid: string): string => `/api/organizations/${org}/projects/${uuid}`;

export const conversationUrl = (uuid: string): string => `${ORIGIN}/chat/${uuid}`;

/** Id da conversa a partir da URL (`/chat/{uuid}`) ou do próprio uuid. */
export function parseConversationId(urlOrId: string): string | undefined {
  if (UUID_RE.test(urlOrId)) return urlOrId.toLowerCase();
  try {
    const u = new URL(urlOrId);
    if (u.hostname !== 'claude.ai') return undefined;
    const id = u.pathname.match(/^\/chat\/([^/]+)\/?$/)?.[1];
    return id !== undefined && UUID_RE.test(id) ? id.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

/** A organização da conta pessoal: a primeira que pode conversar. */
export function pickOrganization(orgs: unknown): string {
  if (!Array.isArray(orgs) || orgs.length === 0) throw new Error('a conta não tem nenhuma organização no claude.ai');
  const list = orgs as ClaudeOrganization[];
  const org = list.find((o) => o.capabilities?.includes('chat')) ?? list[0];
  if (typeof org?.uuid !== 'string') throw new Error('resposta inesperada de /api/organizations (o formato da API mudou?)');
  return org.uuid;
}

export function toRef(c: ClaudeConversationSummary): ConversationRef {
  return {
    id: c.uuid,
    url: conversationUrl(c.uuid),
    ...(c.name ? { title: c.name } : {}),
    ...(c.updated_at ? { updatedAt: c.updated_at } : {}),
  };
}

/**
 * Ramo ativo da árvore: de `current_leaf_message_uuid` sobe por
 * `parent_message_uuid` até a raiz e inverte. A raiz aponta para um uuid que
 * não está na lista. Sem folha conhecida, usa a última mensagem pelo índice.
 */
export function activeBranch(conv: ClaudeConversation): ClaudeMessage[] {
  const msgs = conv.chat_messages ?? [];
  if (msgs.length === 0) return [];
  const byId = new Map(msgs.map((m) => [m.uuid, m]));
  const leaf =
    (conv.current_leaf_message_uuid ? byId.get(conv.current_leaf_message_uuid) : undefined) ??
    msgs.reduce((a, b) => ((b.index ?? 0) >= (a.index ?? 0) ? b : a));

  const branch: ClaudeMessage[] = [];
  const seen = new Set<string>();
  for (let m: ClaudeMessage | undefined = leaf; m && !seen.has(m.uuid); ) {
    seen.add(m.uuid);
    branch.push(m);
    m = m.parent_message_uuid ? byId.get(m.parent_message_uuid) : undefined;
  }
  return branch.reverse();
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined);

/** Uma linha só, sem quebras, para caber numa citação. */
const oneLine = (s: string, max = 200): string => {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** Resumo de uma chamada de ferramenta, sem o resultado. */
export function summarizeTool(block: ClaudeContentBlock): string {
  const name = block.name ?? 'ferramenta';
  const input = block.input ?? {};
  const key = name.toLowerCase().replace(/[^a-z]/g, '');
  const query = str(input.query);
  const url = str(input.url);
  if ((key === 'websearch' || key === 'search') && query) return `Pesquisou na web: "${oneLine(query)}"`;
  if (key === 'webfetch' && url) return `Abriu a página: ${oneLine(url)}`;
  if (key === 'artifacts') {
    const title = str(input.title);
    return title ? `Artefato: "${oneLine(title)}"` : 'Artefato';
  }
  const detail = str(block.message);
  return detail ? `${name}: ${oneLine(detail)}` : `Usou ${name}`;
}

function fileNames(m: ClaudeMessage): string[] {
  const names = [...(m.attachments ?? []), ...(m.files ?? [])]
    .map((f) => str(f.file_name))
    .filter((n): n is string => n !== undefined);
  return [...new Set(names)];
}

/**
 * Markdown de uma mensagem: texto como veio, cada ferramenta numa linha
 * `> 🔧 …`, raciocínio e resultados de ferramenta de fora, anexos só pelo nome.
 */
export function renderMessage(m: ClaudeMessage): string {
  const blocks = m.content ?? [];
  const failed = new Set(
    blocks.filter((b) => b.type === 'tool_result' && b.is_error && b.tool_use_id).map((b) => b.tool_use_id),
  );
  const parts: string[] = [];
  for (const b of blocks) {
    if (b.type === 'text') {
      const text = b.text?.trim();
      if (text) parts.push(text);
    } else if (b.type === 'tool_use') {
      parts.push(`> 🔧 ${summarizeTool(b)}${b.id && failed.has(b.id) ? ' (falhou)' : ''}`);
    }
    // thinking, tool_result, image e tipos novos ficam de fora.
  }
  if (parts.length === 0 && m.text?.trim()) parts.push(m.text.trim());
  for (const name of fileNames(m)) parts.push(`> 📎 ${name}`);
  return parts.join('\n\n');
}

/** Mensagens do ramo ativo; as vazias somem e as seguidas do mesmo lado se juntam. */
export function toMessages(conv: ClaudeConversation): Message[] {
  const out: Message[] = [];
  for (const m of activeBranch(conv)) {
    if (m.sender !== 'human' && m.sender !== 'assistant') continue;
    const markdown = renderMessage(m);
    if (!markdown) continue;
    const role = m.sender === 'human' ? 'user' : 'assistant';
    const last = out.at(-1);
    if (last?.role === role) {
      last.markdown = `${last.markdown}\n\n${markdown}`;
      continue;
    }
    out.push({ role, markdown, ...(m.created_at ? { createdAt: m.created_at } : {}) });
  }
  return out;
}

function fallbackTitle(messages: Message[]): string | undefined {
  const first = messages.find((m) => m.role === 'user')?.markdown.split('\n').find((l) => l.trim() && !l.startsWith('>'));
  if (!first) return undefined;
  const flat = first.replace(/\s+/g, ' ').trim();
  return flat.length > TITLE_FROM_TEXT ? `${flat.slice(0, TITLE_FROM_TEXT).trim()}…` : flat;
}

export interface ParseOptions {
  /** Nome do projeto, quando a conversa pertence a um. */
  project?: string;
  /** `updated_at` da listagem; tem preferência para a comparação do próximo sync. */
  updatedAt?: string;
}

export function parseConversation(raw: unknown, opts: ParseOptions = {}): Conversation {
  const conv = raw as ClaudeConversation;
  if (!conv || typeof conv.uuid !== 'string' || !Array.isArray(conv.chat_messages)) {
    throw new Error('resposta inesperada da conversa (o formato da API do Claude mudou?)');
  }
  const messages = toMessages(conv);
  const updatedAt = opts.updatedAt ?? conv.updated_at;
  return {
    id: conv.uuid,
    url: conversationUrl(conv.uuid),
    title: str(conv.name) ?? fallbackTitle(messages) ?? 'Sem título',
    ...(conv.created_at ? { createdAt: conv.created_at } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    ...(conv.model ? { model: conv.model } : {}),
    ...(opts.project ? { project: opts.project } : {}),
    messages,
  };
}

/** Busca JSON num caminho da API (relativo à origem do claude.ai). */
export type ApiGet = (path: string) => Promise<unknown>;

/** Erro de HTTP da API, com o status para quem chama decidir. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    path: string,
  ) {
    super(
      status === 401 || status === 403
        ? 'sessão expirada: relogar com chat2md login'
        : status === 429
          ? 'o Claude limitou as requisições (HTTP 429); tente mais tarde'
          : status === 404
            ? `não encontrado (HTTP 404): ${path.split('?')[0]}`
            : `HTTP ${status} em ${path.split('?')[0]}`,
    );
  }
}

/**
 * Lista as conversas, das mais recentes para as mais antigas, paginando por
 * `offset`. `pause` é chamada antes de cada página depois da primeira.
 */
export async function* listSummaries(
  get: ApiGet,
  org: string,
  limit: number,
  pause: () => Promise<void> = async () => {},
): AsyncGenerator<ClaudeConversationSummary> {
  let offset = 0;
  let yielded = 0;
  while (yielded < limit) {
    const size = Math.min(PAGE_SIZE, Number.isFinite(limit) ? limit - yielded : PAGE_SIZE);
    if (offset > 0) await pause();
    const page = await get(conversationsPath(org, size, offset));
    if (!Array.isArray(page)) throw new Error('resposta inesperada da lista de conversas (o formato da API do Claude mudou?)');
    for (const c of page as ClaudeConversationSummary[]) {
      if (yielded >= limit) return;
      yielded++;
      yield c;
    }
    if (page.length < size) return;
    offset += page.length;
  }
}
