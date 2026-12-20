import { createRequire } from 'node:module';
import { htmlToMarkdown } from '../../markdown/turndown.js';
import type { ConversationRef, Message } from '../types.js';
import {
  DOCUMENT_CHIP,
  GENERATED_IMAGE,
  NOISE,
  REPORT_CONTENT,
  REPORT_SOURCES,
  SELECTORS,
  SIDEBAR_ITEM,
  SIDEBAR_LINKS,
  SIDEBAR_PIN,
} from './selectors.js';

// Os tipos publicados pelo domino não formam um módulo, então um import comum não compila.
const { createDocument } = createRequire(import.meta.url)('@mixmark-io/domino') as {
  createDocument(html: string): Document;
};

export const ORIGIN = 'https://gemini.google.com';
const TITLE_MAX = 60;

/** Todos os elementos do primeiro seletor que encontrar algo. */
function queryAll(root: ParentNode, selectors: readonly string[]): Element[] {
  for (const selector of selectors) {
    const found = Array.from(root.querySelectorAll(selector));
    if (found.length > 0) return found;
  }
  return [];
}

function queryFirst(root: ParentNode, selectors: readonly string[]): Element | undefined {
  return queryAll(root, selectors)[0];
}

/**
 * Interpreta o link de uma conversa (`/app/{id}` ou `/gem/{gemId}/{id}`, com ou
 * sem `/u/{n}`). Devolve undefined para links que não são de conversa, como a
 * página inicial de um Gem.
 */
export function parseConversationUrl(href: string): ConversationRef | undefined {
  let url: URL;
  try {
    url = new URL(href, ORIGIN);
  } catch {
    return undefined;
  }
  if (url.origin !== ORIGIN) return undefined;
  const id = url.pathname.match(/^(?:\/u\/\d+)?\/(?:app|gem\/[^/]+)\/([\w-]+)\/?$/)?.[1];
  return id ? { id, url: `${ORIGIN}${url.pathname.replace(/\/$/, '')}` } : undefined;
}

/** Conversas da barra lateral, na ordem em que aparecem, sem repetição. */
export function parseSidebar(html: string): ConversationRef[] {
  const refs = new Map<string, ConversationRef>();
  for (const link of Array.from(createDocument(html).querySelectorAll(SIDEBAR_LINKS))) {
    const ref = parseConversationUrl(link.getAttribute('href') ?? '');
    if (!ref || refs.has(ref.id)) continue;
    const pinned = Boolean(link.closest(SIDEBAR_ITEM)?.querySelector(SIDEBAR_PIN));
    refs.set(ref.id, pinned ? { ...ref, pinned } : ref);
  }
  return [...refs.values()];
}

/** Título sem o sufixo do produto; undefined se for só o nome do produto. */
export function cleanTitle(raw: string): string | undefined {
  const title = raw
    .replace(/[\u200e\u200f\u202a-\u202e]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s[-–—]\s(?:Google )?Gemini$/, '');
  return title === '' || /^(?:Google )?Gemini$/.test(title) ? undefined : title;
}

function titleFromQuestion(text: string): string | undefined {
  const line = text.replace(/\s+/g, ' ').trim();
  if (!line) return undefined;
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX).trimEnd()}…` : line;
}

function text(root: ParentNode, selector: string): string {
  return (root.querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** Troca um bloco interativo por um parágrafo simples. */
function replaceWithParagraph(el: Element, tag: 'strong' | 'em', label: string, rest = ''): void {
  const doc = el.ownerDocument;
  const p = doc.createElement('p');
  const inline = doc.createElement(tag);
  inline.textContent = label;
  p.appendChild(inline);
  if (rest) p.appendChild(doc.createTextNode(rest));
  el.parentNode?.replaceChild(p, el);
}

/** Ajusta a marcação própria do Gemini ao que o conversor comum entende. */
function normalizeContent(content: Element): void {
  const doc = content.ownerDocument;

  // A linguagem do código fica num cabeçalho visual, fora do <pre>.
  for (const block of Array.from(content.querySelectorAll('code-block'))) {
    const lang = block.querySelector('.code-block-decoration > span')?.textContent?.trim();
    const code = block.querySelector('pre code') ?? block.querySelector('pre');
    // Sem linguagem, o cabeçalho traz um rótulo genérico com mais de uma palavra.
    if (lang && /^[\w+#.-]+$/.test(lang) && code && !/(?:language|lang)-/.test(code.getAttribute('class') ?? '')) {
      code.classList.add(`language-${lang.toLowerCase()}`);
    }
  }

  // A fórmula TeX original fica em data-math, nem sempre com a anotação do KaTeX.
  for (const math of Array.from(content.querySelectorAll('[data-math]'))) {
    const katex = doc.createElement('span');
    katex.setAttribute('class', math.classList.contains('math-block') ? 'katex-display' : 'katex');
    const annotation = doc.createElement('annotation');
    annotation.setAttribute('encoding', 'application/x-tex');
    annotation.textContent = math.getAttribute('data-math');
    katex.appendChild(annotation);
    math.parentNode?.replaceChild(katex, math);
  }

  for (const card of Array.from(content.querySelectorAll('rich-list-card'))) {
    const rows = Array.from(card.querySelectorAll('rich-list-row'), (row) => text(row, '.row-text')).filter(Boolean);
    replaceWithParagraph(card, 'strong', text(card, '.title'), rows.length > 0 ? `: ${rows.join(' · ')}` : '');
  }
  for (const chip of Array.from(content.querySelectorAll(DOCUMENT_CHIP))) {
    replaceWithParagraph(chip, 'em', `(documento: ${text(chip, '.card-title')})`);
  }
  for (const card of Array.from(content.querySelectorAll('action-card'))) {
    if (card.querySelector('audio-player')) {
      replaceWithParagraph(card, 'em', `(áudio: ${text(card, '.title-text')})`);
    }
  }

  for (const el of Array.from(content.querySelectorAll(NOISE.join(', ')))) el.parentNode?.removeChild(el);
}

function contentToMarkdown(content: Element): string {
  normalizeContent(content);
  return htmlToMarkdown(content.innerHTML);
}

function parseUserQuery(query: Element): string {
  const lines = queryAll(query, SELECTORS.queryTextLine).map((line) => (line.textContent ?? '').trimEnd());
  return lines.join('\n').trim() || '*(mensagem sem texto: imagem ou anexo)*';
}

function parseResponse(response: Element): string {
  const thoughts = Array.from(response.querySelectorAll('model-thoughts'));
  for (const el of thoughts) el.parentNode?.removeChild(el);

  const images = Array.from(response.querySelectorAll(GENERATED_IMAGE));
  for (const el of images) el.parentNode?.removeChild(el);

  const content = queryFirst(response, SELECTORS.modelResponseContent);
  const parts = content ? [contentToMarkdown(content)] : [];
  return [...parts, ...images.map(() => '![imagem gerada]()')].filter(Boolean).join('\n\n');
}

export interface ParsedConversation {
  title: string;
  messages: Message[];
}

/** Lê a página de uma conversa já carregada por inteiro. */
export function parseConversation(html: string): ParsedConversation {
  const doc = createDocument(html);
  const messages: Message[] = [];

  for (const turn of queryAll(doc, SELECTORS.conversationTurn)) {
    const query = queryFirst(turn, SELECTORS.userQuery);
    if (query) messages.push({ role: 'user', markdown: parseUserQuery(query) });
    const response = queryFirst(turn, SELECTORS.modelResponse);
    const markdown = response ? parseResponse(response) : '';
    if (markdown) messages.push({ role: 'assistant', markdown });
  }

  // Sem nenhuma resposta, é mais provável que o layout tenha mudado. Melhor
  // falhar do que sobrescrever uma nota boa com uma vazia.
  if (!messages.some((m) => m.role === 'assistant')) {
    throw new Error('nenhuma resposta encontrada na página: o layout do Gemini pode ter mudado');
  }

  const firstQuestion = messages.find((m) => m.role === 'user')?.markdown ?? '';
  const title = cleanTitle(doc.title) ?? titleFromQuestion(firstQuestion) ?? 'Conversa sem título';
  return { title, messages };
}

/** Relatório do Deep Research aberto no painel lateral, com as fontes usadas. */
export function parseReport(panelHtml: string): Message {
  const doc = createDocument(panelHtml);
  const content = doc.querySelector(REPORT_CONTENT);
  const report = content ? contentToMarkdown(content) : '';
  if (!report) throw new Error('relatório do Deep Research vazio: o layout do Gemini pode ter mudado');

  const sources = Array.from(doc.querySelectorAll(REPORT_SOURCES), (link) => {
    const url = link.getAttribute('href') ?? '';
    const title = text(link, '[data-test-id="sub-title"]') || text(link, '[data-test-id="domain-name"]') || url;
    return `- [${title.replace(/[[\]]/g, '\\$&')}](<${url}>)`;
  });
  const parts = sources.length > 0 ? [report, '## Fontes', sources.join('\n')] : [report];
  return { role: 'assistant', markdown: parts.join('\n\n') };
}
