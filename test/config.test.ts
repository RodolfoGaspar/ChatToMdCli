import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { ConfigError, expandEnv, outputFolderFor, parseConfig } from '../src/config.js';

const env = { LOCALAPPDATA: 'C:\\Users\\Teste\\AppData\\Local' };

describe('config', () => {
  it('aceita o arquivo de exemplo e expande %LOCALAPPDATA%', async () => {
    const raw = JSON.parse(await readFile('chat2md.config.example.json', 'utf8'));
    const c = parseConfig(raw, env);
    expect(c.profileDir).toBe('C:\\Users\\Teste\\AppData\\Local\\chat2md\\profile');
    expect(c.stateFile).toBe('C:\\Users\\Teste\\AppData\\Local\\chat2md\\state.json');
    expect(c.platforms.gemini.enabled).toBe(true);
    expect(c.platforms.claude.enabled).toBe(false);
  });

  it('preenche padrões', () => {
    const c = parseConfig({ vaultPath: 'D:\\Vault' }, env);
    expect(c.maxPerRun).toBe(50);
    expect(c.delayMs).toEqual([2000, 5000]);
    expect(c.outputFolder).toBe('AI/{platform}');
  });

  it.each([
    [{}, /vaultPath/],
    [{ vaultPath: 'D:\\V', maxPerRun: 0 }, /maxPerRun/],
    [{ vaultPath: 'D:\\V', delayMs: [5000, 1000] }, /delayMs/],
    [{ vaultPath: 'D:\\V', outputFolder: '../fora' }, /outputFolder/],
    [{ vaultPath: 'D:\\V', platforms: { bard: { enabled: true } } }, /bard/],
    [{ vaultPath: 'D:\\V', platforms: { gemini: { enabled: 'sim' } } }, /gemini/],
  ])('recusa configuração inválida %#', (raw, msg) => {
    expect(() => parseConfig(raw, env)).toThrow(msg);
  });

  it('avisa quando a variável não existe', () => {
    expect(() => expandEnv('%NAO_EXISTE%\\x', {})).toThrow(ConfigError);
  });

  it('substitui {platform} na pasta de saída', () => {
    expect(outputFolderFor({ outputFolder: 'AI\\{platform}\\' }, 'claude')).toBe('AI/claude');
  });
});
