import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const RENAME_ATTEMPTS = 6;
const RENAME_DELAY_MS = 50;

/**
 * `rename` que insiste por até 750 ms. No Windows, o antivírus, o OneDrive ou
 * o Obsidian podem segurar o arquivo por um instante.
 */
export async function renameWithRetry(from: string, to: string, renameFn: typeof rename = rename): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await renameFn(from, to);
      return;
    } catch (err) {
      const busy = ['EPERM', 'EACCES', 'EBUSY'].includes((err as NodeJS.ErrnoException).code ?? '');
      if (!busy || attempt >= RENAME_ATTEMPTS) throw err;
      await new Promise((resolve) => setTimeout(resolve, RENAME_DELAY_MS * attempt));
    }
  }
}

/**
 * Grava em `arquivo.tmp` e renomeia por cima do destino, para que nenhum
 * leitor (o Obsidian, por exemplo) veja o arquivo pela metade.
 */
export async function writeFileAtomic(file: string, content: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  try {
    await writeFile(tmp, content, 'utf8');
    await renameWithRetry(tmp, file);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}
