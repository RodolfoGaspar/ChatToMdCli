import { spawnSync } from 'node:child_process';
import { access, readdir, readFile, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { LockError, lockFileFor, withStateLock } from '../src/lock.js';
import { silentLog } from '../src/log.js';
import type { Extractor, Platform } from '../src/platforms/types.js';
import { loadState, saveState } from '../src/state.js';
import { syncPlatform } from '../src/sync.js';
import { fakeConversation, tempDir } from './helpers.js';

async function setup() {
  const dir = await tempDir();
  const stateFile = path.join(dir, 'dados', 'state.json');
  return { dir, stateFile, lock: lockFileFor(stateFile) };
}

/** Deixa no lugar uma trava de outra execução. */
async function plantLock(stateFile: string, content: string): Promise<void> {
  await withStateLock(stateFile, async () => {}); // cria a pasta
  await writeFile(lockFileFor(stateFile), content);
}

const lockOf = (pid: number, startedAt = new Date().toISOString()) =>
  JSON.stringify({ pid, startedAt, token: 'ficticio' });

function deadPid(): number {
  return spawnSync(process.execPath, ['-e', '']).pid;
}

describe('withStateLock', () => {
  it('cria a trava, devolve o resultado e a remove no fim', async () => {
    const t = await setup();
    const r = await withStateLock(t.stateFile, async () => {
      expect(JSON.parse(await readFile(t.lock, 'utf8')).pid).toBe(process.pid);
      return 42;
    });
    expect(r).toBe(42);
    await expect(access(t.lock)).rejects.toThrow();
  });

  it('remove a trava mesmo quando a execução falha', async () => {
    const t = await setup();
    await expect(
      withStateLock(t.stateFile, async () => {
        throw new Error('falha simulada');
      }),
    ).rejects.toThrow('falha simulada');
    await expect(access(t.lock)).rejects.toThrow();
  });

  it('recusa com mensagem clara e preserva a trava de um processo vivo', async () => {
    const t = await setup();
    const content = lockOf(process.pid);
    await plantLock(t.stateFile, content);
    const attempt = withStateLock(t.stateFile, async () => {});
    await expect(attempt).rejects.toBeInstanceOf(LockError);
    await expect(attempt).rejects.toThrow(/Outra execução do chat2md está em andamento \(pid \d+/);
    expect(await readFile(t.lock, 'utf8')).toBe(content);
  });

  it.each([
    ['de um processo que já terminou', () => lockOf(deadPid())],
    ['anterior à última inicialização do computador', () => lockOf(process.pid, '2001-01-01T00:00:00.000Z')],
  ])('assume a trava %s', async (_nome, content) => {
    const t = await setup();
    await plantLock(t.stateFile, content());
    expect(await withStateLock(t.stateFile, async () => 'ok')).toBe('ok');
    // Só os nomes que a trava cria: outros programas podem deixar temporários na pasta.
    const left = await readdir(path.dirname(t.lock));
    expect(left.filter((f) => f.startsWith(path.basename(t.lock)))).toEqual([]);
  });

  it('só assume uma trava ilegível se ela for antiga', async () => {
    const t = await setup();
    await plantLock(t.stateFile, '');
    await expect(withStateLock(t.stateFile, async () => {})).rejects.toBeInstanceOf(LockError);

    const old = new Date(Date.now() - 60_000);
    await utimes(t.lock, old, old);
    expect(await withStateLock(t.stateFile, async () => 'ok')).toBe('ok');
  });

  it('não apaga a trava de outra execução ao terminar', async () => {
    const t = await setup();
    const other = lockOf(process.pid);
    await withStateLock(t.stateFile, () => writeFile(t.lock, other));
    expect(await readFile(t.lock, 'utf8')).toBe(other);
  });

  it('dois syncs simultâneos: o segundo é recusado e nenhuma entrada se perde', async () => {
    const t = await setup();
    const config = parseConfig({ vaultPath: t.dir }, { LOCALAPPDATA: t.dir });
    const sync = (platform: Platform, gate: Promise<void>, onStart = () => {}) =>
      withStateLock(t.stateFile, async () => {
        const state = await loadState(t.stateFile);
        const conv = fakeConversation({ id: `conv-${platform}-ficticia` });
        const extractor: Extractor = {
          platform,
          home: 'https://example.invalid/',
          isLoggedIn: async () => true,
          async *listConversations() {
            onStart();
            await gate;
            yield { id: conv.id, url: conv.url };
          },
          fetchConversation: async () => conv,
        };
        return syncPlatform({
          config,
          state,
          extractor,
          page: {} as Page,
          log: silentLog,
          persistState: () => saveState(t.stateFile, state),
        });
      });

    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    let first!: Promise<unknown>;
    await new Promise<void>((started) => {
      first = sync('claude', gate, started);
    });
    await expect(sync('gemini', Promise.resolve())).rejects.toBeInstanceOf(LockError);
    open();
    await first;
    await sync('gemini', Promise.resolve());

    const { platforms } = await loadState(t.stateFile);
    expect(Object.keys(platforms.claude ?? {})).toEqual(['conv-claude-ficticia']);
    expect(Object.keys(platforms.gemini ?? {})).toEqual(['conv-gemini-ficticia']);
  });
});
