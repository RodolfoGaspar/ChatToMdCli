import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** Trava ilegível há mais tempo que isto é resto de uma execução interrompida. */
const UNREADABLE_GRACE_MS = 10_000;
/** Folga na comparação com a hora em que o computador ligou. */
const BOOT_MARGIN_MS = 60_000;
const MAX_ATTEMPTS = 5;

interface LockInfo {
  pid: number;
  startedAt: string;
  /** Identifica esta trava, para ninguém apagar a de outra execução. */
  token: string;
}

export class LockError extends Error {}

/** Trava que protege o arquivo de estado e o perfil do Chrome. */
export const lockFileFor = (stateFile: string): string => `${stateFile}.lock`;

function parseLock(text: string): LockInfo | undefined {
  try {
    const raw = JSON.parse(text) as Partial<LockInfo> | null;
    if (!raw || !Number.isInteger(raw.pid) || raw.pid! <= 0) return undefined;
    if (typeof raw.token !== 'string' || Number.isNaN(Date.parse(raw.startedAt ?? ''))) return undefined;
    return raw as LockInfo;
  } catch {
    return undefined;
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0); // o sinal 0 só testa se o processo existe
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

async function isStale(file: string, info: LockInfo | undefined): Promise<boolean> {
  // Ilegível: pode ser outra execução que criou o arquivo e ainda não escreveu nele.
  if (!info) return Date.now() - (await stat(file)).mtimeMs > UNREADABLE_GRACE_MS;
  // Depois de reiniciar, o mesmo pid pode pertencer a outro programa.
  const bootedAt = Date.now() - os.uptime() * 1000;
  return Date.parse(info.startedAt) < bootedAt - BOOT_MARGIN_MS || !isAlive(info.pid);
}

const isMissing = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === 'ENOENT';

/**
 * Remove uma trava abandonada. O rename garante que só uma execução a retire;
 * se outra já a tiver trocado por uma trava nova, essa é devolvida.
 */
async function removeStale(file: string, staleText: string): Promise<void> {
  const aside = `${file}.${randomUUID()}`;
  await rename(file, aside);
  const text = await readFile(aside, 'utf8');
  if (text !== staleText) await writeFile(file, text, { flag: 'wx' });
  await rm(aside, { force: true });
}

async function acquire(file: string): Promise<string> {
  await mkdir(path.dirname(file), { recursive: true });
  const token = randomUUID();
  const info: LockInfo = { pid: process.pid, startedAt: new Date().toISOString(), token };

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      await writeFile(file, JSON.stringify(info), { encoding: 'utf8', flag: 'wx' });
      return token;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    try {
      const text = await readFile(file, 'utf8');
      const holder = parseLock(text);
      if (!(await isStale(file, holder))) {
        const who = holder ? ` (pid ${holder.pid}, desde ${new Date(holder.startedAt).toLocaleString('pt-BR')})` : '';
        throw new LockError(
          `Outra execução do chat2md está em andamento${who}. Espere ela terminar e tente de novo. ` +
            `Se tiver certeza de que não há nenhuma, apague ${file}.`,
        );
      }
      await removeStale(file, text);
    } catch (err) {
      // Liberada entre uma operação e outra: tenta de novo.
      if (!isMissing(err)) throw err;
    }
  }
  throw new LockError(`Não foi possível obter a trava ${file}. Tente de novo.`);
}

async function release(file: string, token: string): Promise<void> {
  try {
    if (parseLock(await readFile(file, 'utf8'))?.token !== token) return;
  } catch (err) {
    if (isMissing(err)) return;
    throw err;
  }
  await rm(file, { force: true, maxRetries: 5, retryDelay: 50 });
}

/**
 * Executa `fn` com a trava do arquivo de estado. Se outra execução a tiver,
 * falha na hora com LockError. O estado precisa ser lido dentro de `fn`: lido
 * antes, poderia estar desatualizado e apagar o que a outra execução gravou.
 */
export async function withStateLock<T>(stateFile: string, fn: () => Promise<T>): Promise<T> {
  const file = lockFileFor(stateFile);
  const token = await acquire(file);
  try {
    return await fn();
  } finally {
    await release(file, token);
  }
}
