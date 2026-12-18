import { toLocalIso } from './markdown/frontmatter.js';

type Level = 'info' | 'warn' | 'error';

export interface Logger {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
}

function stamp(): string {
  return toLocalIso(new Date()).replace('T', ' ').slice(0, 19);
}

function write(level: Level, msg: string): void {
  const line = `${stamp()} ${level.toUpperCase().padEnd(5)} ${msg}`;
  if (level === 'info') console.log(line);
  else console.error(line);
}

export const log: Logger = {
  info: (msg) => write('info', msg),
  warn: (msg) => write('warn', msg),
  error: (msg) => write('error', msg),
};

/** Logger que não imprime nada (testes). */
export const silentLog: Logger = { info() {}, warn() {}, error() {} };
