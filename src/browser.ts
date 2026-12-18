import { spawn } from 'node:child_process';
import { access, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium, type BrowserContext } from 'playwright-core';

/** Caminhos comuns do Chrome no Windows. */
export function chromeCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
  const rel = path.join('Google', 'Chrome', 'Application', 'chrome.exe');
  return [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA]
    .filter((dir): dir is string => Boolean(dir))
    .map((dir) => path.join(dir, rel));
}

export async function findChrome(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  if (env.CHAT2MD_CHROME) return env.CHAT2MD_CHROME;
  for (const candidate of chromeCandidates(env)) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // tenta o próximo
    }
  }
  throw new Error('Chrome não encontrado. Instale o Google Chrome ou defina CHAT2MD_CHROME com o caminho do chrome.exe.');
}

/**
 * Abre o Chrome normal (sem automação) no perfil dedicado, para o login manual.
 * O Google recusa login em navegador controlado por automação.
 */
export async function openLoginChrome(profileDir: string, urls: string[]): Promise<void> {
  await mkdir(profileDir, { recursive: true });
  const chrome = await findChrome();
  const child = spawn(chrome, [`--user-data-dir=${profileDir}`, '--no-first-run', ...urls], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
}

export interface LaunchOptions {
  profileDir: string;
  headless: boolean;
}

/** Abre o contexto persistente do Playwright usando o Chrome instalado. */
export async function launchBrowser({ profileDir, headless }: LaunchOptions): Promise<BrowserContext> {
  await mkdir(profileDir, { recursive: true });
  try {
    return await chromium.launchPersistentContext(profileDir, {
      channel: 'chrome',
      headless,
      viewport: { width: 1400, height: 900 },
      args: ['--disable-blink-features=AutomationControlled'],
    });
  } catch (err) {
    const msg = (err as Error).message;
    if (/ProcessSingleton|profile.*in use|user data directory is already in use/i.test(msg)) {
      throw new Error('O perfil do chat2md já está aberto em outro Chrome. Feche a janela do "chat2md login" e tente de novo.');
    }
    throw err;
  }
}
