import { appendFile, readdir, readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { silentLog } from '../src/log.js';
import type { Conversation, ConversationRef, Extractor } from '../src/platforms/types.js';
import { emptyState, type State } from '../src/state.js';
import { syncPlatform, type SyncOptions } from '../src/sync.js';
import { fakeConversation, tempDir } from './helpers.js';

const page = {} as Page;

/** Extrator fictício com conversas em memória, da mais recente para a mais antiga. */
function fakeExtractor(convs: Conversation[], opts: { withUpdatedAt?: boolean; failIds?: string[]; pinnedIds?: string[] } = {}) {
  const fetched: string[] = [];
  const extractor: Extractor = {
    platform: 'claude',
    home: 'https://example.invalid/',
    isLoggedIn: async () => true,
    async *listConversations(_page, limit) {
      for (const c of convs.slice(0, limit)) {
        const ref: ConversationRef = { id: c.id, url: c.url };
        if (opts.withUpdatedAt) ref.updatedAt = c.updatedAt;
        if (opts.pinnedIds?.includes(c.id)) ref.pinned = true;
        yield ref;
      }
    },
    async fetchConversation(_page, ref) {
      fetched.push(ref.id);
      if (opts.failIds?.includes(ref.id)) throw new Error('falha simulada');
      const c = convs.find((x) => x.id === ref.id);
      if (!c) throw new Error('não encontrada');
      return structuredClone(c);
    },
  };
  return { extractor, fetched };
}

function makeConvs(n: number): Conversation[] {
  return Array.from({ length: n }, (_, i) =>
    fakeConversation({
      id: `conv-${String(i).padStart(4, '0')}-ficticia`,
      url: `https://example.invalid/chat/${i}`,
      title: `Conversa ${i}`,
      updatedAt: '2026-12-01T00:00:00Z',
    }),
  );
}

async function setup(maxPerRun = 50) {
  const vault = await tempDir();
  const config = parseConfig({ vaultPath: vault, maxPerRun, delayMs: [10, 20] }, { LOCALAPPDATA: vault });
  const state = emptyState();
  const sleeps: number[] = [];
  let saves = 0;
  const run = (extractor: Extractor, opts: SyncOptions = {}, s: State = state) =>
    syncPlatform(
      {
        config,
        state: s,
        extractor,
        page,
        log: silentLog,
        persistState: async () => {
          saves++;
        },
        sleep: async (ms) => {
          sleeps.push(ms);
        },
        now: () => new Date('2026-12-18T12:00:00Z'),
        random: () => 0.5,
      },
      opts,
    );
  return { vault, config, state, sleeps, saves: () => saves, run };
}

describe('syncPlatform', () => {
  it('exporta tudo na primeira vez e grava o estado após cada conversa', async () => {
    const t = await setup();
    const { extractor } = fakeExtractor(makeConvs(3), { withUpdatedAt: true });
    const r = await t.run(extractor);
    expect(r).toMatchObject({ exported: 3, unchanged: 0, errors: 0, stoppedBy: 'end' });
    expect(t.saves()).toBe(3);
    expect(await readdir(path.join(t.vault, 'AI/claude'))).toHaveLength(3);
    expect(Object.keys(t.state.platforms.claude ?? {})).toHaveLength(3);
  });

  it('espera delayMs entre conversas, não antes da primeira', async () => {
    const t = await setup();
    const { extractor } = fakeExtractor(makeConvs(3), { withUpdatedAt: true });
    await t.run(extractor);
    expect(t.sleeps).toEqual([15, 15]);
  });

  it('com updatedAt, para depois de 5 seguidas sem mudança e sem abrir nenhuma', async () => {
    const t = await setup();
    const convs = makeConvs(20);
    await t.run(fakeExtractor(convs, { withUpdatedAt: true }).extractor, { full: true });

    const { extractor, fetched } = fakeExtractor(convs, { withUpdatedAt: true });
    const r = await t.run(extractor);
    expect(r).toMatchObject({ exported: 0, unchanged: 5, stoppedBy: 'unchanged' });
    expect(fetched).toEqual([]);
  });

  it('conversas fixadas sem mudança não contam para a parada', async () => {
    const t = await setup();
    const convs = makeConvs(12);
    const pinnedIds = convs.slice(0, 5).map((c) => c.id);
    await t.run(fakeExtractor(convs, { pinnedIds }).extractor);

    convs[5] = { ...convs[5]!, messages: [{ role: 'user', markdown: 'nova' }] };
    const r = await t.run(fakeExtractor(convs, { pinnedIds }).extractor);
    // 5 fixadas + 5 seguidas depois da alterada.
    expect(r).toMatchObject({ exported: 1, unchanged: 10, stoppedBy: 'unchanged' });
  });

  it('com updatedAt, exporta só as que mudaram', async () => {
    const t = await setup();
    const convs = makeConvs(10);
    await t.run(fakeExtractor(convs, { withUpdatedAt: true }).extractor);

    convs[1] = { ...convs[1]!, updatedAt: '2026-12-17T00:00:00Z', messages: [{ role: 'user', markdown: 'nova' }] };
    const { extractor, fetched } = fakeExtractor(convs, { withUpdatedAt: true });
    const r = await t.run(extractor);
    expect(fetched).toEqual([convs[1]!.id]);
    // 1 sem mudança antes da alterada + 5 seguidas depois dela.
    expect(r).toMatchObject({ exported: 1, unchanged: 6, stoppedBy: 'unchanged' });
  });

  it('sem updatedAt, compara pelo hash e não regrava o que não mudou', async () => {
    const t = await setup();
    const convs = makeConvs(8);
    await t.run(fakeExtractor(convs).extractor);

    const { extractor, fetched } = fakeExtractor(convs);
    const r = await t.run(extractor);
    expect(r).toMatchObject({ exported: 0, unchanged: 5, stoppedBy: 'unchanged' });
    expect(fetched).toHaveLength(5);
  });

  it('respeita maxPerRun e --limit', async () => {
    const t = await setup(4);
    const { extractor, fetched } = fakeExtractor(makeConvs(10), { withUpdatedAt: true });
    const r = await t.run(extractor, { full: true });
    expect(r).toMatchObject({ exported: 4, stoppedBy: 'limit' });
    expect(fetched).toHaveLength(4);

    const t2 = await setup(4);
    const r2 = await t2.run(fakeExtractor(makeConvs(10), { withUpdatedAt: true }).extractor, { limit: 2 });
    expect(r2.exported).toBe(2);
  });

  it('--full continua o backfill de onde parou', async () => {
    const t = await setup(3);
    const convs = makeConvs(7);
    await t.run(fakeExtractor(convs, { withUpdatedAt: true }).extractor, { full: true });
    await t.run(fakeExtractor(convs, { withUpdatedAt: true }).extractor, { full: true });
    const r = await t.run(fakeExtractor(convs, { withUpdatedAt: true }).extractor, { full: true });
    expect(r).toMatchObject({ exported: 1, stoppedBy: 'end' });
    expect(Object.keys(t.state.platforms.claude ?? {})).toHaveLength(7);
  });

  it('--full sem updatedAt não reabre o que já foi exportado', async () => {
    const t = await setup(3);
    const convs = makeConvs(7);
    await t.run(fakeExtractor(convs).extractor, { full: true });
    const { extractor, fetched } = fakeExtractor(convs);
    const r = await t.run(extractor, { full: true });
    expect(fetched).toEqual(convs.slice(3, 6).map((c) => c.id));
    expect(r).toMatchObject({ exported: 3, unchanged: 3, stoppedBy: 'limit' });
  });

  it('dry-run não grava arquivo nem estado', async () => {
    const t = await setup();
    const r = await t.run(fakeExtractor(makeConvs(2), { withUpdatedAt: true }).extractor, { dryRun: true });
    expect(r.exported).toBe(2);
    expect(t.saves()).toBe(0);
    expect(t.state.platforms.claude).toBeUndefined();
    await expect(readdir(path.join(t.vault, 'AI'))).rejects.toThrow();
  });

  it('segue depois de uma falha e desiste após 3 seguidas', async () => {
    const t = await setup();
    const convs = makeConvs(6);
    const ids = convs.map((c) => c.id);
    const r1 = await t.run(fakeExtractor(convs, { withUpdatedAt: true, failIds: [ids[0]!] }).extractor);
    expect(r1).toMatchObject({ exported: 5, errors: 1, stoppedBy: 'end' });

    const t2 = await setup();
    const r2 = await t2.run(fakeExtractor(convs, { failIds: ids.slice(0, 4) }).extractor);
    expect(r2).toMatchObject({ exported: 0, errors: 3, lastError: 'falha simulada', stoppedBy: 'errors' });
  });

  it('não inventa a data de criação quando a plataforma não informa', async () => {
    const t = await setup();
    const convs = makeConvs(1).map((c) => ({ ...c, createdAt: undefined }));
    await t.run(fakeExtractor(convs).extractor);
    const entry = Object.values(t.state.platforms.claude ?? {})[0]!;
    expect(entry.createdAt).toBeUndefined();
    expect(entry.file).toBe('AI/claude/Conversa 0.md');
  });

  it.each([{ full: true }, { full: false }])('converte notas do formato antigo uma única vez (%o)', async (opts) => {
    const t = await setup();
    const convs = makeConvs(7).map((c) => ({ ...c, createdAt: undefined }));
    await t.run(fakeExtractor(convs).extractor);

    // Volta nome e estado ao formato antigo, com uma anotação do usuário.
    for (const entry of Object.values(t.state.platforms.claude ?? {})) {
      const old = entry.file.replace('AI/claude/', 'AI/claude/2026-12-18 ');
      await rename(path.join(t.vault, entry.file), path.join(t.vault, old));
      await appendFile(path.join(t.vault, old), 'Minha anotação.');
      Object.assign(entry, { file: old, createdAt: '2026-12-18T12:00:00.000Z', noteFormat: undefined });
    }

    expect(await t.run(fakeExtractor(convs).extractor, opts)).toMatchObject({ exported: 7, unchanged: 0 });
    const files = await readdir(path.join(t.vault, 'AI/claude'));
    expect(files.sort()).toEqual(convs.map((c) => `${c.title}.md`));
    const note = await readFile(path.join(t.vault, 'AI/claude/Conversa 0.md'), 'utf8');
    expect(note).toContain('Minha anotação.');
    expect(note).toMatch(/^created:$/m);

    expect(await t.run(fakeExtractor(convs).extractor, opts)).toMatchObject({ exported: 0 });
  });
});
