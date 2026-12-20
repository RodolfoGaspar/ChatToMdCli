import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { PLATFORMS, type Platform } from './platforms/types.js';

export interface PlatformConfig {
  enabled: boolean;
}

export interface Config {
  vaultPath: string;
  outputFolder: string;
  profileDir: string;
  stateFile: string;
  headless: boolean;
  maxPerRun: number;
  delayMs: [number, number];
  platforms: Record<Platform, PlatformConfig>;
}

export const DEFAULT_CONFIG_FILE = 'chat2md.config.json';

const DEFAULTS: Omit<Config, 'vaultPath'> = {
  outputFolder: 'AI/{platform}',
  profileDir: '%LOCALAPPDATA%\\chat2md\\profile',
  stateFile: '%LOCALAPPDATA%\\chat2md\\state.json',
  headless: false,
  maxPerRun: 50,
  delayMs: [2000, 5000],
  platforms: {
    gemini: { enabled: true },
    claude: { enabled: false },
    chatgpt: { enabled: false },
    perplexity: { enabled: false },
  },
};

export class ConfigError extends Error {}

/** Expande variáveis no estilo Windows (%LOCALAPPDATA%). */
export function expandEnv(value: string, env: NodeJS.ProcessEnv = process.env): string {
  return value.replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (match, name: string) => {
    const found = env[name] ?? env[name.toUpperCase()];
    if (found === undefined) throw new ConfigError(`Variável de ambiente ${match} não definida.`);
    return found;
  });
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function parseConfig(raw: unknown, env: NodeJS.ProcessEnv = process.env): Config {
  if (!isObject(raw)) throw new ConfigError('A configuração precisa ser um objeto JSON.');

  const vaultPath = raw.vaultPath;
  if (typeof vaultPath !== 'string' || vaultPath.trim() === '') {
    throw new ConfigError('"vaultPath" é obrigatório.');
  }

  const str = (key: 'outputFolder' | 'profileDir' | 'stateFile'): string => {
    const v = raw[key] ?? DEFAULTS[key];
    if (typeof v !== 'string' || v.trim() === '') throw new ConfigError(`"${key}" precisa ser texto.`);
    return v;
  };

  const headless = raw.headless ?? DEFAULTS.headless;
  if (typeof headless !== 'boolean') throw new ConfigError('"headless" precisa ser true ou false.');

  const maxPerRun = raw.maxPerRun ?? DEFAULTS.maxPerRun;
  if (typeof maxPerRun !== 'number' || !Number.isInteger(maxPerRun) || maxPerRun < 1) {
    throw new ConfigError('"maxPerRun" precisa ser um inteiro maior que zero.');
  }

  const delayMs = raw.delayMs ?? DEFAULTS.delayMs;
  if (
    !Array.isArray(delayMs) ||
    delayMs.length !== 2 ||
    !delayMs.every((n) => typeof n === 'number' && n >= 0) ||
    delayMs[0] > delayMs[1]
  ) {
    throw new ConfigError('"delayMs" precisa ser [mínimo, máximo] em milissegundos.');
  }

  const outputFolder = str('outputFolder');
  if (path.isAbsolute(outputFolder) || outputFolder.split(/[\\/]/).includes('..')) {
    throw new ConfigError('"outputFolder" precisa ser um caminho relativo dentro do vault.');
  }

  const platformsRaw = raw.platforms ?? {};
  if (!isObject(platformsRaw)) throw new ConfigError('"platforms" precisa ser um objeto.');
  for (const key of Object.keys(platformsRaw)) {
    if (!(PLATFORMS as readonly string[]).includes(key)) {
      throw new ConfigError(`Plataforma desconhecida em "platforms": ${key}.`);
    }
  }
  const platforms = {} as Record<Platform, PlatformConfig>;
  for (const p of PLATFORMS) {
    const entry = platformsRaw[p];
    if (entry === undefined) {
      platforms[p] = { ...DEFAULTS.platforms[p] };
    } else if (isObject(entry) && typeof entry.enabled === 'boolean') {
      platforms[p] = { enabled: entry.enabled };
    } else {
      throw new ConfigError(`"platforms.${p}.enabled" precisa ser true ou false.`);
    }
  }

  return {
    vaultPath: expandEnv(vaultPath, env),
    outputFolder,
    profileDir: expandEnv(str('profileDir'), env),
    stateFile: expandEnv(str('stateFile'), env),
    headless,
    maxPerRun,
    delayMs: [delayMs[0], delayMs[1]],
    platforms,
  };
}

export async function loadConfig(file = DEFAULT_CONFIG_FILE): Promise<Config> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new ConfigError(
        `Configuração não encontrada em ${path.resolve(file)}. Copie chat2md.config.example.json para chat2md.config.json e ajuste.`,
      );
    }
    throw err;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new ConfigError(`JSON inválido em ${file}: ${(err as Error).message}`);
  }
  return parseConfig(raw);
}

/** Pasta de saída de uma plataforma, relativa ao vault, com barras normais. */
export function outputFolderFor(config: Pick<Config, 'outputFolder'>, platform: Platform): string {
  return config.outputFolder.replaceAll('{platform}', platform).replace(/\\/g, '/').replace(/\/+$/, '');
}
