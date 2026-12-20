import type { Conversation, ConversationRef, Message } from '../types.js';

export const ORIGIN = 'https://chatgpt.com';

// Formato da API interna conferido em dezembro de 2026. Só os campos usados.

export interface ApiListItem {
  id: string;
  title?: string | null;
  /** Na listagem vem como ISO; aceita número Unix por garantia. */
  create_time?: string | number | null;
  update_time?: string | number | null;
  pinned_time?: string | number | null;
  gizmo_id?: string | null;
}

export interface ApiListPage {
  items?: ApiListItem[];
  total?: number;
  limit?: number;
  offset?: number;
}

export interface ApiContentReference {
  type?: string;
  matched_text?: string;
  start_idx?: number;
  end_idx?: number;
  alt?: string | null;
  items?: { title?: string; url?: string; attribution?: string }[];
  url?: string;
  title?: string;
  name?: string;
}

export interface ApiMessage {
  id: string;
  author: { role: string; name?: string | null };
  create_time?: number | null;
  content: {
    content_type: string;
    parts?: unknown[];
    text?: string;
    language?: string;
  };
  recipient?: string;
  channel?: string | null;
  metadata?: {
    is_visually_hidden_from_conversation?: boolean;
    model_slug?: string;
    resolved_model_slug?: string;
    content_references?: ApiContentReference[];
    [key: string]: unknown;
  };
}

export interface ApiNode {
  id: string;
  parent?: string | null;
  children?: string[];
  message?: ApiMessage | null;
}

export interface ApiConversation {
  conversation_id?: string;
  title?: string | null;
  create_time?: number | string | null;
  update_time?: number | string | null;
  current_node?: string | null;
  default_model_slug?: string | null;
  gizmo_id?: string | null;
  mapping: Record<string, ApiNode>;
}

/** Data da API (segundos Unix com fração, ou texto ISO) em ISO 8601 UTC. */
export function toIso(value: number | string | null | undefined): string | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  const d = typeof value === 'number' ? new Date(Math.round(value * 1000)) : new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

export function conversationUrl(id: string): string {
  return `${ORIGIN}/c/${id}`;
}

/** Id da conversa numa URL do ChatGPT (`/c/{id}`, também dentro de projetos e GPTs). */
export function parseConversationUrl(url: string): string | undefined {
  const m = new URL(url, ORIGIN).pathname.match(/\/c\/([0-9a-z-]+)/i);
  return m?.[1];
}

export function parseListItem(item: ApiListItem): ConversationRef {
  const ref: ConversationRef = { id: item.id, url: conversationUrl(item.id) };
  if (item.title) ref.title = item.title;
  const updatedAt = toIso(item.update_time);
  if (updatedAt) ref.updatedAt = updatedAt;
  if (item.pinned_time) ref.pinned = true;
  return ref;
}

/** Nós do ramo ativo, da raiz até `current_node`. */
export function activeBranch(conv: ApiConversation): ApiNode[] {
  const path: ApiNode[] = [];
  const seen = new Set<string>();
  let id = conv.current_node ?? undefined;
  let node = id ? conv.mapping[id] : undefined;
  while (id && node && !seen.has(id)) {
    seen.add(id);
    path.push(node);
    id = node.parent ?? undefined;
    node = id ? conv.mapping[id] : undefined;
  }
  return path.reverse();
}

// Marcadores internos: \ue200tipo\ue202arg\ue202arg…\ue201 (ex.: cite, entity, image_group).
const MARKER = /\ue200([^\ue200-\ue202]*)((?:\ue202[^\ue200-\ue202]*)*)\ue201/g;
const LEGACY_CITATION = /【\d+(?::\d+)?†[^】\n]{0,80}】/g;
const STRAY_MARKER_CHARS = /[\ue200-\ue2ff]/g;

function linkLabel(title: string | undefined, url: string): string {
  const t = title?.trim();
  if (t) return t.replace(/[[\]]/g, '');
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'fonte';
  }
}

/** Texto que substitui uma referência: os links das fontes, ou nada. */
function referenceText(ref: ApiContentReference): string {
  const sources = [...(ref.items ?? []), ...(ref.url ? [{ url: ref.url, title: ref.title }] : [])]
    .filter((s): s is { url: string; title?: string } => typeof s.url === 'string' && /^https?:\/\//.test(s.url));
  const seen = new Set<string>();
  const unique = sources.filter((s) => !seen.has(s.url) && seen.add(s.url));
  if (unique.length > 0) return ` (${unique.map((s) => `[${linkLabel(s.title, s.url)}](${s.url})`).join(', ')})`;
  if (ref.type === 'entity' && ref.name) return ref.name;
  return '';
}

/** Marcadores que sobram sem referência: entidades viram o nome, o resto some. */
function stripMarker(_all: string, kind: string, args: string): string {
  if (kind === 'entity') {
    try {
      const parsed: unknown = JSON.parse(args.split('\ue202')[1] ?? '');
      if (Array.isArray(parsed) && typeof parsed[1] === 'string') return parsed[1];
    } catch {
      // formato desconhecido: remove
    }
  }
  return '';
}

/**
 * Troca os marcadores de citação pelos links de `content_references` e remove
 * os que sobrarem. Só mexe em trechos com marcador: referências de texto
 * comum (sugestões de continuação, por exemplo) ficam como estão.
 */
export function resolveCitations(text: string, refs: ApiContentReference[] = []): string {
  const isMarker = (s: string) => /[\ue200-\ue2ff]/.test(s) || /^【[^】]*】$/.test(s);
  const usable = refs.filter((r) => typeof r.matched_text === 'string' && r.matched_text !== '' && isMarker(r.matched_text));

  // Pelas posições, do fim para o começo, quando batem com o texto.
  let out = text;
  const positioned = usable
    .filter((r) => typeof r.start_idx === 'number' && typeof r.end_idx === 'number')
    .sort((a, b) => (b.start_idx ?? 0) - (a.start_idx ?? 0));
  const done = new Set<ApiContentReference>();
  let lastStart = Number.POSITIVE_INFINITY;
  for (const r of positioned) {
    const start = r.start_idx as number;
    const end = r.end_idx as number;
    if (end <= lastStart && out.slice(start, end) === r.matched_text) {
      out = splice(out, start, end, referenceText(r));
      done.add(r);
      lastStart = start;
    }
  }
  for (const r of usable) {
    if (done.has(r)) continue;
    const pattern = new RegExp(`[ \\t]*${escapeRegExp(r.matched_text as string)}`, 'g');
    out = out.replace(pattern, (m) => keepSpace(m, referenceText(r)));
  }

  return out
    .replace(new RegExp(`[ \\t]*${MARKER.source}`, 'g'), (m, kind: string, args: string) =>
      keepSpace(m, stripMarker(m, kind, args)),
    )
    .replace(new RegExp(`[ \\t]*${LEGACY_CITATION.source}`, 'g'), '')
    .replace(STRAY_MARKER_CHARS, '');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Troca um trecho que começa com os espaços antes do marcador: um link já traz
 * o próprio espaço e um nome (entidade) mantém o espaço de antes.
 */
function keepSpace(matched: string, replacement: string): string {
  if (replacement === '' || replacement.startsWith(' ')) return replacement;
  return (matched.match(/^[ \t]*/)?.[0] ?? '') + replacement;
}

/** Substitui text[start, end) e tira os espaços antes, como em keepSpace. */
function splice(text: string, start: number, end: number, replacement: string): string {
  let head = text.slice(0, start);
  if (replacement === '' || replacement.startsWith(' ')) head = head.replace(/[ \t]+$/, '');
  return head + replacement + text.slice(end);
}

const USER_IMAGE = '![imagem enviada]()';
const GENERATED_IMAGE = '![imagem gerada]()';

function isImagePart(part: unknown): boolean {
  return (
    typeof part === 'object' &&
    part !== null &&
    typeof (part as { content_type?: unknown }).content_type === 'string' &&
    /image/.test((part as { content_type: string }).content_type)
  );
}

function textParts(parts: unknown[] | undefined): string {
  return (parts ?? [])
    .filter((p): p is string => typeof p === 'string')
    .join('\n\n')
    .trim();
}

function fence(code: string, language = ''): string {
  const longest = Math.max(2, ...[...code.matchAll(/`+/g)].map((m) => m[0].length));
  const ticks = '`'.repeat(longest + 1);
  return `${ticks}${language}\n${code.replace(/\n+$/, '')}\n${ticks}`;
}

function codeLanguage(language: string | undefined): string {
  if (!language || language === 'unknown') return 'python';
  return language === 'python3' ? 'python' : language;
}

/** Markdown de uma mensagem do ramo ativo, ou undefined se ela fica de fora. */
export function renderMessage(m: ApiMessage): { role: Message['role']; markdown: string } | undefined {
  const role = m.author.role;
  const type = m.content.content_type;
  if (m.metadata?.is_visually_hidden_from_conversation) return undefined;
  // Raciocínio fica de fora.
  if (type === 'thoughts' || type === 'reasoning_recap') return undefined;

  if (role === 'user') {
    if (type !== 'text' && type !== 'multimodal_text') return undefined;
    const images = (m.content.parts ?? []).filter(isImagePart).map(() => USER_IMAGE);
    const markdown = [textParts(m.content.parts), ...images].filter(Boolean).join('\n\n');
    return markdown ? { role: 'user', markdown } : undefined;
  }

  if (role === 'assistant') {
    if (type === 'code') {
      // JSON enviado a uma ferramenta é a chamada (busca, geração de imagem), não código.
      const code = m.content.text ?? '';
      if (!code.trim() || m.content.language === 'json') return undefined;
      return { role: 'assistant', markdown: fence(code, codeLanguage(m.content.language)) };
    }
    if (type !== 'text' && type !== 'multimodal_text') return undefined;
    // Texto endereçado a uma ferramenta é a chamada dela.
    if (m.recipient && m.recipient !== 'all') return undefined;
    const text = resolveCitations(textParts(m.content.parts), m.metadata?.content_references).trim();
    const images = (m.content.parts ?? []).filter(isImagePart).map(() => GENERATED_IMAGE);
    const markdown = [text, ...images].filter(Boolean).join('\n\n');
    return markdown ? { role: 'assistant', markdown } : undefined;
  }

  if (role === 'tool') {
    // Das ferramentas, só a saída da análise de dados e as imagens geradas.
    if (type === 'execution_output') {
      const out = m.content.text ?? '';
      return out.trim() ? { role: 'assistant', markdown: fence(out) } : undefined;
    }
    if (type === 'multimodal_text') {
      const images = (m.content.parts ?? []).filter(isImagePart).map(() => GENERATED_IMAGE);
      return images.length ? { role: 'assistant', markdown: images.join('\n\n') } : undefined;
    }
  }
  // system, tool sem saída visível, erros etc.
  return undefined;
}

function modelOf(m: ApiMessage): string | undefined {
  const slug = m.metadata?.resolved_model_slug ?? m.metadata?.model_slug;
  return slug && slug !== 'auto' ? slug : undefined;
}

/** Converte a resposta de `/backend-api/conversation/{id}` numa conversa. */
export function parseConversation(api: ApiConversation, ref: ConversationRef): Conversation {
  const messages: Message[] = [];
  let lastModel: string | undefined;

  for (const node of activeBranch(api)) {
    const m = node.message;
    if (!m) continue;
    // O modelo vale também das mensagens que ficam de fora (ex.: a chamada que gera uma imagem).
    const model = m.author.role === 'assistant' ? modelOf(m) : undefined;
    if (model) lastModel = model;
    const rendered = renderMessage(m);
    if (!rendered) continue;

    // Partes seguidas do mesmo lado (texto, código, saída) formam uma mensagem só.
    const prev = messages.at(-1);
    if (prev && prev.role === rendered.role) {
      prev.markdown = `${prev.markdown}\n\n${rendered.markdown}`;
      if (model) prev.model = model;
      continue;
    }
    const msg: Message = { role: rendered.role, markdown: rendered.markdown };
    const createdAt = toIso(m.create_time);
    if (createdAt) msg.createdAt = createdAt;
    if (model) msg.model = model;
    messages.push(msg);
  }

  const defaultModel = api.default_model_slug && api.default_model_slug !== 'auto' ? api.default_model_slug : undefined;
  const firstUser = messages.find((m) => m.role === 'user')?.markdown.replace(/\s+/g, ' ').trim();
  const fallbackTitle = firstUser ? (firstUser.length > 60 ? `${firstUser.slice(0, 60).trimEnd()}…` : firstUser) : 'Sem título';
  const id = api.conversation_id ?? ref.id;

  const conv: Conversation = {
    id,
    url: ref.url || conversationUrl(id),
    title: api.title?.trim() || ref.title?.trim() || fallbackTitle,
    messages,
  };
  const createdAt = toIso(api.create_time);
  if (createdAt) conv.createdAt = createdAt;
  // A listagem e a conversa trazem update_time com precisões diferentes; vale o
  // da listagem, que é o que o sync compara com o estado.
  const updatedAt = ref.updatedAt ?? toIso(api.update_time);
  if (updatedAt) conv.updatedAt = updatedAt;
  const model = lastModel ?? defaultModel;
  if (model) conv.model = model;
  return conv;
}
