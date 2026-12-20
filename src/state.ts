import { readFile } from 'node:fs/promises';
import { writeFileAtomic } from './fsutil.js';
import type { Platform } from './platforms/types.js';

export interface StateEntry {
  title: string;
  /** updatedAt informado pela plataforma; null quando ela não informa. */
  updatedAt: string | null;
  /** Data de criação, quando a plataforma informa. */
  createdAt?: string;
  contentHash: string;
  messageCount: number;
  /** Caminho da nota relativo ao vault, com barras normais. */
  file: string;
  lastSyncedAt: string;
  /** NOTE_FORMAT usado na última gravação; ausente nas notas mais antigas. */
  noteFormat?: number;
}

export interface RunInfo {
  at: string;
  ok: boolean;
  exported: number;
  error?: string;
}

export interface State {
  version: 1;
  platforms: Partial<Record<Platform, Record<string, StateEntry>>>;
  lastRuns: Partial<Record<Platform, RunInfo>>;
}

export class StateError extends Error {}

export function emptyState(): State {
  return { version: 1, platforms: {}, lastRuns: {} };
}

export async function loadState(file: string): Promise<State> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return emptyState();
    throw err;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new StateError(`Arquivo de estado corrompido (${file}): ${(err as Error).message}`);
  }
  if (typeof raw !== 'object' || raw === null || (raw as { version?: unknown }).version !== 1) {
    throw new StateError(`Versão do arquivo de estado não suportada: ${file}`);
  }
  const s = raw as Partial<State>;
  return { version: 1, platforms: s.platforms ?? {}, lastRuns: s.lastRuns ?? {} };
}

export async function saveState(file: string, state: State): Promise<void> {
  await writeFileAtomic(file, `${JSON.stringify(state, null, 2)}\n`);
}

export function getEntry(state: State, platform: Platform, id: string): StateEntry | undefined {
  return state.platforms[platform]?.[id];
}

export function setEntry(state: State, platform: Platform, id: string, entry: StateEntry): void {
  (state.platforms[platform] ??= {})[id] = entry;
}
