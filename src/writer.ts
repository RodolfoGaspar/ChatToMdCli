import { createHash } from 'node:crypto';
import { access, readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { renameWithRetry, writeFileAtomic } from './fsutil.js';
import { renderFrontmatter, toLocalDate, toLocalIso } from './markdown/frontmatter.js';
import { PLATFORM_LABELS, type Conversation, type Platform } from './platforms/types.js';

/** Tudo abaixo desta linha é do usuário e é preservado nas regravações. */
export const END_MARKER = '<!-- chat2md:fim -->';

const MAX_TITLE = 80;
const FALLBACK_TITLE = 'Sem título';

/** Remove o que o Windows não aceita em nome de arquivo e limita o tamanho. */
export function sanitizeTitle(title: string): string {
  let t = title
    .replace(/[\\/:*?"<>|]/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length > MAX_TITLE) t = Array.from(t).slice(0, MAX_TITLE).join('').trim();
  // O Windows não aceita nomes terminados em ponto ou espaço.
  t = t.replace(/[. ]+$/, '');
  return t || FALLBACK_TITLE;
}

/**
 * Oito primeiros caracteres alfanuméricos do id, ignorando prefixos como `c_`
 * (ids do Gemini). Garantem um nome de arquivo único.
 */
export function shortId(id: string): string {
  const core = id.replace(/^[a-z]{1,3}_/i, '').replace(/[^a-z0-9]/gi, '');
  return (core || id).slice(0, 8);
}

export function buildFileName(createdAt: Date, title: string, id: string): string {
  return `${toLocalDate(createdAt)} ${sanitizeTitle(title)} (${shortId(id)}).md`;
}

/** Caminho da nota relativo ao vault, com barras normais. */
export function buildRelPath(folder: string, createdAt: Date, title: string, id: string): string {
  return path.posix.join(folder, buildFileName(createdAt, title, id));
}

/** Corpo da nota (mensagens), sem frontmatter nem marcador. */
export function renderBody(platform: Platform, conv: Conversation): string {
  const assistant = `## 🤖 ${PLATFORM_LABELS[platform]}`;
  return conv.messages
    .map((m) => `${m.role === 'user' ? '## 🧑 Você' : assistant}\n\n${m.markdown.trim()}`)
    .join('\n\n');
}

/**
 * Hash do que vem da plataforma (título, modelo e mensagens). Não inclui a data
 * de exportação, então só muda quando a conversa muda.
 */
export function contentHash(platform: Platform, conv: Conversation): string {
  const h = createHash('sha256');
  h.update(JSON.stringify([conv.title, conv.model ?? null, conv.project ?? null, conv.truncated === true]));
  h.update('\n');
  h.update(renderBody(platform, conv));
  return `sha256:${h.digest('hex')}`;
}

function isoOrUndefined(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : toLocalIso(d);
}

export interface RenderOptions {
  platform: Platform;
  conv: Conversation;
  /** Data de criação efetiva (da plataforma ou do primeiro sync). */
  createdAt: Date;
  exportedAt: Date;
}

/** Nota completa até o marcador de fim, inclusive. */
export function renderNote({ platform, conv, createdAt, exportedAt }: RenderOptions): string {
  const model = conv.model ?? conv.messages.findLast((m) => m.role === 'assistant' && m.model)?.model;
  const fm = renderFrontmatter({
    title: conv.title,
    platform,
    source: conv.url,
    conversation_id: conv.id,
    project: conv.project,
    created: toLocalIso(createdAt),
    updated: isoOrUndefined(conv.updatedAt),
    exported: toLocalIso(exportedAt),
    model,
    messages: conv.messages.length,
    tags: ['ai', `ai/${platform}`],
    chat2md_truncated: conv.truncated ? true : undefined,
  });
  return `${fm}\n\n${renderBody(platform, conv)}\n\n${END_MARKER}\n`;
}

/** Texto do usuário abaixo do marcador (vazio se não houver marcador). */
export function userTail(existing: string): string {
  const idx = existing.indexOf(END_MARKER);
  if (idx === -1) return '';
  return existing.slice(idx + END_MARKER.length).replace(/^\r?\n/, '');
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function readIfExists(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

export interface WriteNoteOptions extends RenderOptions {
  vaultPath: string;
  /** Pasta relativa ao vault (já com {platform} substituído). */
  folder: string;
  /** Caminho relativo registrado no estado, se a conversa já foi exportada. */
  previousFile?: string;
  dryRun?: boolean;
}

export interface WriteNoteResult {
  /** Caminho relativo ao vault, com barras normais. */
  file: string;
  /** true se a nota antiga foi renomeada (título mudou). */
  renamed: boolean;
}

/**
 * Grava a nota no vault de forma atômica. Se o título mudou, renomeia a nota
 * antiga em vez de criar outra; o texto abaixo do marcador é preservado.
 */
export async function writeNote(opts: WriteNoteOptions): Promise<WriteNoteResult> {
  const file = buildRelPath(opts.folder, opts.createdAt, opts.conv.title, opts.conv.id);
  const abs = path.join(opts.vaultPath, file);
  let renamed = false;

  if (opts.previousFile && opts.previousFile !== file) {
    const prevAbs = path.join(opts.vaultPath, opts.previousFile);
    if ((await exists(prevAbs)) && !(await exists(abs))) {
      renamed = true;
      if (!opts.dryRun) {
        await mkdir(path.dirname(abs), { recursive: true });
        await renameWithRetry(prevAbs, abs);
      }
    }
  }
  if (opts.dryRun) return { file, renamed };

  const existing = await readIfExists(abs);
  const tail = existing === undefined ? '' : userTail(existing);
  await writeFileAtomic(abs, renderNote(opts) + tail);
  return { file, renamed };
}
