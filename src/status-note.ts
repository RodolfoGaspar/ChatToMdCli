import { access } from 'node:fs/promises';
import path from 'node:path';
import type { Config } from './config.js';
import { writeFileAtomic } from './fsutil.js';
import { renderFrontmatter, toLocalIso } from './markdown/frontmatter.js';
import { PLATFORM_LABELS, PLATFORMS, type Platform } from './platforms/types.js';
import type { State } from './state.js';

export const STATUS_NOTE_NAME = '_chat2md-status.md';

const MAX_ERROR = 300;

export interface PlatformFailure {
  platform: Platform;
  /** Início da execução que falhou (ISO 8601). */
  at: string;
  error: string;
}

/**
 * Caminho da nota de status, relativo ao vault: a pasta acima das pastas das
 * plataformas (`AI/{platform}` → `AI/_chat2md-status.md`).
 */
export function statusNoteFile(config: Pick<Config, 'outputFolder'>): string {
  const segments = config.outputFolder.split(/[\\/]/).filter(Boolean);
  const idx = segments.findIndex((s) => s.includes('{platform}'));
  return path.posix.join(...(idx === -1 ? segments : segments.slice(0, idx)), STATUS_NOTE_NAME);
}

/**
 * Plataformas cuja última execução falhou. Considera as habilitadas e as desta
 * execução, para que um sync de uma só plataforma não esconda a falha de outra.
 */
export function currentFailures(
  config: Pick<Config, 'platforms'>,
  state: State,
  ran: readonly Platform[],
): PlatformFailure[] {
  return PLATFORMS.flatMap((platform) => {
    const run = state.lastRuns[platform];
    if (!run || run.ok || !(config.platforms[platform].enabled || ran.includes(platform))) return [];
    return [{ platform, at: run.at, error: run.error ?? 'erro não registrado' }];
  });
}

/** Deixa a mensagem em uma linha e segura para um trecho de código do Markdown. */
function cleanError(error: string): string {
  const line = error
    // Os erros do Playwright vêm com cores do terminal.
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;]*m/g, '')
    .replace(/`/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  const chars = Array.from(line);
  return chars.length > MAX_ERROR ? `${chars.slice(0, MAX_ERROR).join('')}…` : line || 'erro sem mensagem';
}

const readable = (date: Date): string => toLocalIso(date).slice(0, 16).replace('T', ' ');

export function renderStatusNote(failures: readonly PlatformFailure[], now: Date): string {
  const lines = [renderFrontmatter({ updated: toLocalIso(now), failures: failures.length }), '', '# Status do chat2md', ''];
  if (failures.length === 0) {
    lines.push(`✅ Sem falhas pendentes desde ${readable(now)}.`, '');
  } else {
    for (const f of failures) {
      lines.push(
        `## ⚠️ ${PLATFORM_LABELS[f.platform]}`,
        '',
        `- **Data:** ${readable(new Date(f.at))}`,
        `- **Erro:** \`${cleanError(f.error)}\``,
        '',
      );
    }
  }
  lines.push('Nota gerada pelo `chat2md sync`. O que for escrito aqui é substituído.', '');
  return lines.join('\n');
}

/**
 * Grava a nota quando há falhas. Sem falhas, só atualiza a nota que já existir,
 * para que um erro resolvido não continue aparecendo. Devolve o caminho
 * relativo ao vault, ou undefined se não gravou nada.
 */
export async function writeStatusNote(
  config: Pick<Config, 'vaultPath' | 'outputFolder'>,
  failures: readonly PlatformFailure[],
  now: Date = new Date(),
): Promise<string | undefined> {
  const file = statusNoteFile(config);
  const abs = path.join(config.vaultPath, file);
  if (failures.length === 0) {
    try {
      await access(abs);
    } catch {
      return undefined;
    }
  }
  await writeFileAtomic(abs, renderStatusNote(failures, now));
  return file;
}
