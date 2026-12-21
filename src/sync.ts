import type { Page } from 'playwright-core';
import { outputFolderFor, type Config } from './config.js';
import type { Logger } from './log.js';
import type { ConversationRef, Extractor } from './platforms/types.js';
import { getEntry, setEntry, type State } from './state.js';
import { contentHash, NOTE_FORMAT, writeNote } from './writer.js';

/** Para de paginar depois de tantas conversas seguidas sem mudança. */
export const UNCHANGED_STOP_AFTER = 5;
/** Desiste da plataforma depois de tantas falhas seguidas. */
export const MAX_CONSECUTIVE_ERRORS = 3;

export interface SyncDeps {
  config: Config;
  state: State;
  extractor: Extractor;
  page: Page;
  log: Logger;
  /** Grava o estado; chamado depois de cada conversa. */
  persistState: () => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  random?: () => number;
}

export interface SyncOptions {
  /** Ignora a regra das conversas seguidas sem mudança (backfill). */
  full?: boolean;
  /** Máximo de conversas abertas nesta execução (padrão: config.maxPerRun). */
  limit?: number;
  dryRun?: boolean;
}

export interface SyncResult {
  exported: number;
  unchanged: number;
  errors: number;
  /** Mensagem da última falha, quando houve alguma. */
  lastError?: string;
  stoppedBy: 'end' | 'unchanged' | 'limit' | 'errors';
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function refUnchanged(ref: ConversationRef, entryUpdatedAt: string | null | undefined): boolean {
  return ref.updatedAt !== undefined && entryUpdatedAt !== undefined && entryUpdatedAt === ref.updatedAt;
}

/** As fixadas vêm antes das recentes, então não indicam que o resto da lista é antigo. */
function countsForStop(ref: ConversationRef): boolean {
  return ref.pinned !== true;
}

export async function syncPlatform(deps: SyncDeps, opts: SyncOptions = {}): Promise<SyncResult> {
  const { config, state, extractor, page, log } = deps;
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? (() => new Date());
  const random = deps.random ?? Math.random;
  const platform = extractor.platform;
  const folder = outputFolderFor(config, platform);
  const limit = Math.min(opts.limit ?? config.maxPerRun, config.maxPerRun);
  const [minDelay, maxDelay] = config.delayMs;

  const result: SyncResult = { exported: 0, unchanged: 0, errors: 0, stoppedBy: 'end' };
  let opened = 0;
  let streak = 0;
  let consecutiveErrors = 0;

  // A listagem é preguiçosa; o limite só evita rolar a lista inteira à toa.
  const listLimit = opts.full ? Number.POSITIVE_INFINITY : limit + UNCHANGED_STOP_AFTER * 2;
  const pause = () => sleep(minDelay + Math.floor(random() * (maxDelay - minDelay + 1)));

  for await (const ref of extractor.listConversations(page, listLimit, { pause })) {
    const entry = getEntry(state, platform, ref.id);
    const formatCurrent = entry?.noteFormat === NOTE_FORMAT;

    // No backfill (--full), o que já está no estado é pulado sem abrir quando a
    // plataforma não informa updatedAt; senão cada execução gastaria o maxPerRun
    // reabrindo as mesmas conversas e nunca chegaria às antigas.
    const skip =
      entry !== undefined &&
      formatCurrent &&
      (refUnchanged(ref, entry.updatedAt) || (opts.full === true && ref.updatedAt === undefined));
    if (skip) {
      result.unchanged++;
      if (opts.full) continue;
      if (countsForStop(ref) && ++streak >= UNCHANGED_STOP_AFTER) {
        result.stoppedBy = 'unchanged';
        break;
      }
      continue;
    }

    if (opened >= limit) {
      result.stoppedBy = 'limit';
      break;
    }
    if (opened > 0) await pause();
    opened++;

    try {
      const conv = await extractor.fetchConversation(page, ref);
      consecutiveErrors = 0;
      const hash = contentHash(platform, conv);
      const syncedAt = now();

      if (entry && formatCurrent && entry.contentHash === hash) {
        result.unchanged++;
        if (!opts.dryRun) {
          setEntry(state, platform, ref.id, {
            ...entry,
            updatedAt: conv.updatedAt ?? ref.updatedAt ?? entry.updatedAt,
            lastSyncedAt: syncedAt.toISOString(),
          });
          await deps.persistState();
        }
        if (countsForStop(ref) && ++streak >= UNCHANGED_STOP_AFTER && !opts.full) {
          result.stoppedBy = 'unchanged';
          break;
        }
        continue;
      }

      streak = 0;
      // Nas notas antigas, createdAt podia ser só a data do primeiro sync.
      const created = conv.createdAt ?? (formatCurrent ? entry?.createdAt : undefined);
      const createdAt = created === undefined ? undefined : new Date(created);
      const written = await writeNote({
        vaultPath: config.vaultPath,
        folder,
        platform,
        conv,
        createdAt,
        exportedAt: syncedAt,
        previousFile: entry?.file,
        dryRun: opts.dryRun,
      });
      result.exported++;
      log.info(`${opts.dryRun ? '[dry-run] gravaria' : 'gravou'} ${written.file}${written.renamed ? ' (renomeada)' : ''}`);

      if (!opts.dryRun) {
        setEntry(state, platform, ref.id, {
          title: conv.title,
          updatedAt: conv.updatedAt ?? ref.updatedAt ?? null,
          createdAt: createdAt?.toISOString(),
          contentHash: hash,
          messageCount: conv.messages.length,
          file: written.file,
          lastSyncedAt: syncedAt.toISOString(),
          noteFormat: NOTE_FORMAT,
        });
        await deps.persistState();
      }
    } catch (err) {
      result.errors++;
      result.lastError = (err as Error).message;
      log.error(`${platform}: falha em ${ref.url}: ${(err as Error).message}`);
      if (++consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
        result.stoppedBy = 'errors';
        break;
      }
    }
  }

  return result;
}
