import type { Conversation, ConversationRef, Message } from '../types.js';

export const ORIGIN = 'https://www.perplexity.ai';
const TITLE_MAX = 60;
const NO_TEXT = '*(mensagem sem texto: imagem ou anexo)*';

/** Item de `POST /rest/thread/list_ask_threads` (só o que é usado). */
export interface ApiListItem {
  slug?: string;
  uuid?: string;
  title?: string | null;
  query_str?: string | null;
  last_query_datetime?: string | null;
}

export interface ApiWebResult {
  name?: string | null;
  url?: string | null;
}

export interface ApiBlock {
  intended_usage?: string;
  markdown_block?: { answer?: string | null; chunks?: string[] | null } | null;
  web_result_block?: { web_results?: ApiWebResult[] | null } | null;
  sources_mode_block?: { web_results?: ApiWebResult[] | null } | null;
  [other: string]: unknown;
}

export interface ApiEntry {
  uuid?: string;
  query_str?: string | null;
  mode?: string | null;
  status?: string | null;
  display_model?: string | null;
  entry_created_datetime?: string | null;
  updated_datetime?: string | null;
  blocks?: ApiBlock[] | null;
}

/** Resposta de `GET /rest/thread/{slug}` (só o que é usado). */
export interface ApiThread {
  entries?: ApiEntry[] | null;
  has_next_page?: boolean;
  thread_metadata?: {
    title?: string | null;
    created_at?: string | null;
    updated_at?: string | null;
    is_ask_deep_research?: boolean;
  } | null;
}

export function conversationUrl(slug: string): string {
  return `${ORIGIN}/session/${slug}`;
}

/** Id (slug) de um link de conversa, no formato novo `/session/` ou no antigo `/search/`. */
export function parseConversationUrl(href: string): string | undefined {
  let url: URL;
  try {
    url = new URL(href, ORIGIN);
  } catch {
    return undefined;
  }
  if (!/(?:^|\.)perplexity\.ai$/.test(url.hostname)) return undefined;
  return url.pathname.match(/^\/(?:session|search)\/([\w.-]+)\/?$/)?.[1];
}

export function parseListItem(item: ApiListItem): ConversationRef | undefined {
  const slug = item.slug ?? item.uuid;
  if (!slug) return undefined;
  // Sem updatedAt de propósito: a mudança é detectada pelo hash do Markdown.
  const title = (item.title ?? item.query_str ?? '').trim();
  return { id: slug, url: conversationUrl(slug), ...(title ? { title: titleFromQuestion(title) } : {}) };
}

/** Datas do Perplexity às vezes vêm sem fuso; nesse caso são UTC. */
export function toIso(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const withZone = /(?:Z|[+-]\d\d:?\d\d)$/.test(value) ? value : `${value}Z`;
  const d = new Date(withZone);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

export function titleFromQuestion(text: string): string | undefined {
  const line = text.replace(/\s+/g, ' ').trim();
  if (!line) return undefined;
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX).trimEnd()}…` : line;
}

function markdownOf(block: ApiBlock): string {
  const md = block.markdown_block;
  if (!md) return '';
  return (md.answer ?? (md.chunks ?? []).join('')).trim();
}

/**
 * Texto final da resposta. O Perplexity manda o mesmo texto em mais de um bloco
 * (`ask_text_0_markdown`, `ask_text`); o `ask_text` é o definitivo. Os blocos
 * de plano (passos da pesquisa) ficam de fora.
 */
export function answerOf(entry: ApiEntry): string {
  const blocks = (entry.blocks ?? []).filter((b) => b.markdown_block);
  const final = blocks.find((b) => b.intended_usage === 'ask_text');
  if (final && markdownOf(final)) return markdownOf(final);
  for (const b of [...blocks].reverse()) {
    const text = markdownOf(b);
    if (text) return text;
  }
  return '';
}

/** Fontes na ordem em que as citações `[n]` as numeram (n = posição + 1). */
export function sourcesOf(entry: ApiEntry): ApiWebResult[] {
  for (const b of entry.blocks ?? []) {
    const results = b.web_result_block?.web_results;
    if (results && results.length > 0) return results;
  }
  for (const b of entry.blocks ?? []) {
    const results = b.sources_mode_block?.web_results;
    if (results && results.length > 0) return results;
  }
  return [];
}

/**
 * Numeração das notas de rodapé de uma conversa inteira: a mesma fonte usa
 * sempre o mesmo número, e cada definição aparece uma vez só.
 */
export class Footnotes {
  private readonly numbers = new Map<string, number>();

  /** Número da fonte e se ela é nova nesta conversa. */
  number(source: ApiWebResult): { n: number; isNew: boolean } | undefined {
    const key = (source.url ?? '').trim() || (source.name ?? '').trim();
    if (!key) return undefined;
    const known = this.numbers.get(key);
    if (known !== undefined) return { n: known, isNew: false };
    const n = this.numbers.size + 1;
    this.numbers.set(key, n);
    return { n, isNew: true };
  }
}

function definition(n: number, source: ApiWebResult): string {
  const url = (source.url ?? '').trim();
  const name = (source.name ?? '').replace(/\s+/g, ' ').trim();
  if (!/^https?:\/\//.test(url)) return `[^${n}]: ${name || url}`;
  const label = (name || new URL(url).hostname.replace(/^www\./, '')).replace(/[[\]]/g, '\\$&');
  return `[^${n}]: [${label}](<${url}>)`;
}

// Blocos de código cercados e código inline: as citações dentro deles ficam como estão.
const CODE = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)/;
// [n] que não é link ([n](url)), referência ([n]: …) nem nota de rodapé ([^n]).
// Os espaços antes (o "citation-nbsp" da página) saem junto.
const CITATION = /[ \t\u00a0\u202f]*\[(\d{1,3})\](?![(:])/g;

/**
 * Troca as citações `[n]` por notas de rodapé `[^m]`, com a numeração da
 * conversa. As definições das fontes novas vão no fim da resposta. Citações sem
 * fonte correspondente são removidas.
 */
export function resolveCitations(text: string, sources: ApiWebResult[], notes: Footnotes): string {
  const fresh: string[] = [];
  const parts = text.split(CODE);
  const body = parts
    .map((part, i) => {
      if (i % 2 === 1) return part; // código
      let last = '';
      let lastEnd = -1;
      return part.replace(CITATION, (m: string, num: string, offset: number) => {
        const adjacent = offset === lastEnd;
        lastEnd = offset + m.length;
        const source = sources[Number(num) - 1];
        const note = source ? notes.number(source) : undefined;
        if (!note) return '';
        if (note.isNew) fresh.push(definition(note.n, source as ApiWebResult));
        const ref = `[^${note.n}]`;
        // A mesma fonte citada duas vezes em seguida ([1][1]) vira uma nota só.
        if (adjacent && ref === last) return '';
        last = ref;
        return ref;
      });
    })
    .join('');
  return fresh.length > 0 ? `${body.trimEnd()}\n\n${fresh.join('\n')}` : body;
}

export interface ParseOptions {
  ref: ConversationRef;
  truncated?: boolean;
}

/** Converte a thread da API numa conversa: um par pergunta/resposta por entry. */
export function parseThread(thread: ApiThread, { ref, truncated }: ParseOptions): Conversation {
  const entries = [...(thread.entries ?? [])].sort((a, b) => {
    const ta = Date.parse(toIso(a.entry_created_datetime) ?? '') || 0;
    const tb = Date.parse(toIso(b.entry_created_datetime) ?? '') || 0;
    return ta - tb;
  });
  const notes = new Footnotes();
  const messages: Message[] = [];
  let model: string | undefined;

  for (const entry of entries) {
    const createdAt = toIso(entry.entry_created_datetime);
    const question = (entry.query_str ?? '').trim();
    messages.push({ role: 'user', markdown: question || NO_TEXT, ...(createdAt ? { createdAt } : {}) });

    const answer = answerOf(entry);
    if (!answer) continue;
    const entryModel = entry.display_model?.trim() || undefined;
    if (entryModel) model = entryModel;
    messages.push({
      role: 'assistant',
      markdown: resolveCitations(answer, sourcesOf(entry), notes),
      ...(createdAt ? { createdAt } : {}),
      ...(entryModel ? { model: entryModel } : {}),
    });
  }

  // Sem nenhuma resposta, é mais provável que a API tenha mudado. Melhor falhar
  // do que sobrescrever uma nota boa com uma vazia.
  if (!messages.some((m) => m.role === 'assistant')) {
    throw new Error('nenhuma resposta encontrada na conversa: a API do Perplexity pode ter mudado');
  }

  const meta = thread.thread_metadata ?? {};
  const firstQuestion = entries.map((e) => e.query_str ?? '').find((q) => q.trim()) ?? '';
  const title = titleFromQuestion(firstQuestion) ?? titleFromQuestion(meta.title ?? '') ?? 'Conversa sem título';
  const createdAt = toIso(meta.created_at) ?? messages[0]?.createdAt;
  const updatedAt = toIso(meta.updated_at);

  return {
    id: ref.id,
    url: ref.url,
    title,
    messages,
    ...(createdAt ? { createdAt } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    ...(model ? { model } : {}),
    ...(truncated ? { truncated } : {}),
  };
}
