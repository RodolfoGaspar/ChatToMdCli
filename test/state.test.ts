import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { emptyState, getEntry, loadState, saveState, setEntry, StateError } from '../src/state.js';
import { tempDir } from './helpers.js';

const entry = {
  title: 'Exemplo',
  updatedAt: null,
  createdAt: '2026-12-10T12:00:00.000Z',
  contentHash: 'sha256:abc',
  messageCount: 2,
  file: 'AI/gemini/2026-12-10 Exemplo (abcd1234).md',
  lastSyncedAt: '2026-12-18T02:10:00.000Z',
};

describe('state', () => {
  it('começa vazio quando o arquivo não existe', async () => {
    const dir = await tempDir();
    expect(await loadState(path.join(dir, 'nao-existe.json'))).toEqual(emptyState());
  });

  it('grava e lê de volta, criando a pasta', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'sub', 'state.json');
    const s = emptyState();
    setEntry(s, 'gemini', 'c_abcd1234', entry);
    await saveState(file, s);

    const loaded = await loadState(file);
    expect(getEntry(loaded, 'gemini', 'c_abcd1234')).toEqual(entry);
    expect(getEntry(loaded, 'claude', 'c_abcd1234')).toBeUndefined();
    expect(JSON.parse(await readFile(file, 'utf8')).version).toBe(1);
  });

  it('recusa JSON corrompido', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'state.json');
    await writeFile(file, '{ quebrado');
    await expect(loadState(file)).rejects.toBeInstanceOf(StateError);
  });

  it('recusa versão desconhecida', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'state.json');
    await writeFile(file, JSON.stringify({ version: 99, platforms: {} }));
    await expect(loadState(file)).rejects.toBeInstanceOf(StateError);
  });

  it('aceita estado antigo sem lastRuns', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'state.json');
    await writeFile(file, JSON.stringify({ version: 1, platforms: {} }));
    expect((await loadState(file)).lastRuns).toEqual({});
  });
});
