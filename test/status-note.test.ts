import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { emptyState } from '../src/state.js';
import { currentFailures, renderStatusNote, statusNoteFile, writeStatusNote } from '../src/status-note.js';
import { tempDir } from './helpers.js';

const now = new Date(2026, 11, 20, 23, 5);
const at = new Date(2026, 11, 20, 23, 0).toISOString();
const failure = { platform: 'claude' as const, at, error: 'sessão expirada: relogar com chat2md login' };

describe('statusNoteFile', () => {
  it.each([
    ['AI/{platform}', 'AI/_chat2md-status.md'],
    ['Notas\\IA\\{platform}\\chats', 'Notas/IA/_chat2md-status.md'],
    ['Conversas', 'Conversas/_chat2md-status.md'],
    ['{platform}', '_chat2md-status.md'],
  ])('%s → %s', (outputFolder, expected) => {
    expect(statusNoteFile({ outputFolder })).toBe(expected);
  });
});

describe('currentFailures', () => {
  const config = parseConfig(
    { vaultPath: 'X:\\vault', platforms: { claude: { enabled: true }, chatgpt: { enabled: false } } },
    { LOCALAPPDATA: 'X:\\local' },
  );

  it('mantém a falha de uma plataforma habilitada que não rodou agora', () => {
    const state = emptyState();
    state.lastRuns.claude = { at, ok: false, exported: 0, error: failure.error };
    state.lastRuns.gemini = { at, ok: true, exported: 2 };
    expect(currentFailures(config, state, ['gemini'])).toEqual([failure]);
  });

  it('só inclui uma plataforma desabilitada se ela rodou agora', () => {
    const state = emptyState();
    state.lastRuns.chatgpt = { at, ok: false, exported: 0, error: 'x' };
    expect(currentFailures(config, state, ['gemini'])).toEqual([]);
    expect(currentFailures(config, state, ['chatgpt'])).toHaveLength(1);
  });
});

describe('renderStatusNote', () => {
  it('mostra a plataforma, a data e o erro', () => {
    const note = renderStatusNote([failure], now);
    expect(note).toContain('## ⚠️ Claude');
    expect(note).toContain('- **Data:** 2026-12-20 23:00');
    expect(note).toContain('- **Erro:** `sessão expirada: relogar com chat2md login`');
  });

  it('põe erros do Playwright em uma linha, sem cores nem crases', () => {
    const error = 'Timeout\n\u001b[2m  - waiting for `x`\u001b[22m';
    expect(renderStatusNote([{ ...failure, error }], now)).toContain("`Timeout - waiting for 'x'`");
  });
});

describe('writeStatusNote', () => {
  it('grava com falhas, não cria sem falhas e atualiza a que já existe', async () => {
    const vaultPath = await tempDir();
    const config = { vaultPath, outputFolder: 'AI/{platform}' };
    expect(await writeStatusNote(config, [], now)).toBeUndefined();
    expect(await readdir(vaultPath)).toEqual([]);

    expect(await writeStatusNote(config, [failure], now)).toBe('AI/_chat2md-status.md');
    const abs = path.join(vaultPath, 'AI/_chat2md-status.md');
    expect(await readFile(abs, 'utf8')).toContain('Claude');

    await writeStatusNote(config, [], now);
    const note = await readFile(abs, 'utf8');
    expect(note).toContain('Sem falhas pendentes');
    expect(note).not.toContain('Claude');
  });

  it('não mexe nas outras notas da pasta', async () => {
    const vaultPath = await tempDir();
    await mkdir(path.join(vaultPath, 'AI'));
    await writeFile(path.join(vaultPath, 'AI/outra.md'), 'minha');
    await writeStatusNote({ vaultPath, outputFolder: 'AI/{platform}' }, [failure], now);
    expect(await readFile(path.join(vaultPath, 'AI/outra.md'), 'utf8')).toBe('minha');
  });
});
