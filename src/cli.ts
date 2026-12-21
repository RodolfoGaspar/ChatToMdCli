#!/usr/bin/env node
import { Command, InvalidArgumentError } from 'commander';
import { launchBrowser, openLoginChrome } from './browser.js';
import { DEFAULT_CONFIG_FILE, loadConfig, type Config } from './config.js';
import { withStateLock } from './lock.js';
import { log } from './log.js';
import { renderBody } from './writer.js';
import { EXTRACTORS, HOMES } from './platforms/index.js';
import { isPlatform, PLATFORMS, type Platform } from './platforms/types.js';
import { loadState, saveState, type State } from './state.js';
import { currentFailures, writeStatusNote, type PlatformFailure } from './status-note.js';
import { syncPlatform } from './sync.js';

function parsePlatform(value: string): Platform {
  if (!isPlatform(value)) throw new InvalidArgumentError(`use uma destas: ${PLATFORMS.join(', ')}`);
  return value;
}

function parsePositiveInt(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new InvalidArgumentError('precisa ser um inteiro maior que zero');
  return n;
}

const program = new Command()
  .name('chat2md')
  .description('Exporta suas próprias conversas de assistentes de IA para notas Markdown.')
  .option('-c, --config <arquivo>', 'arquivo de configuração', DEFAULT_CONFIG_FILE);

const configFile = (): string => program.opts<{ config: string }>().config;

program
  .command('login')
  .description('abre o Chrome normal no perfil dedicado para você fazer login nas plataformas')
  .action(async () => {
    const config = await loadConfig(configFile());
    await openLoginChrome(config.profileDir, PLATFORMS.map((p) => HOMES[p]));
    log.info(`Chrome aberto no perfil ${config.profileDir}.`);
    log.info('Entre nas plataformas e feche a janela antes de rodar o sync.');
  });

interface SyncCliOptions {
  platform?: Platform;
  full?: boolean;
  limit?: number;
  dryRun?: boolean;
}

/** Uma falha ao gravar a nota de status não pode esconder o resultado do sync. */
async function updateStatusNote(config: Config, failures: PlatformFailure[]): Promise<void> {
  try {
    const file = await writeStatusNote(config, failures);
    if (file && failures.length > 0) log.warn(`Falhas registradas em ${file}.`);
  } catch (err) {
    log.error(`Não foi possível gravar a nota de status: ${(err as Error).message}`);
  }
}

async function runSync(config: Config, state: State, opts: SyncCliOptions): Promise<boolean> {
  const platforms = opts.platform ? [opts.platform] : PLATFORMS.filter((p) => config.platforms[p].enabled);
  if (platforms.length === 0) {
    log.warn('Nenhuma plataforma habilitada na configuração.');
    return true;
  }

  const persist = () => (opts.dryRun ? Promise.resolve() : saveState(config.stateFile, state));
  let ctx: Awaited<ReturnType<typeof launchBrowser>>;
  try {
    ctx = await launchBrowser({ profileDir: config.profileDir, headless: config.headless });
  } catch (err) {
    // Sem navegador, todas falham. O estado não é gravado: nenhuma plataforma
    // chegou a rodar.
    const at = new Date().toISOString();
    const error = (err as Error).message;
    if (!opts.dryRun) await updateStatusNote(config, platforms.map((platform) => ({ platform, at, error })));
    throw err;
  }
  let allOk = true;
  try {
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    for (const platform of platforms) {
      const extractor = EXTRACTORS[platform];
      if (!extractor) {
        log.warn(`${platform}: extrator ainda não implementado, pulando.`);
        continue;
      }
      const at = new Date().toISOString();
      try {
        await page.goto(extractor.home, { waitUntil: 'domcontentloaded' });
        if (!(await extractor.isLoggedIn(page))) {
          throw new Error('sessão expirada: relogar com chat2md login');
        }
        const r = await syncPlatform(
          { config, state, extractor, page, log, persistState: persist },
          { full: opts.full, limit: opts.limit, dryRun: opts.dryRun },
        );
        log.info(
          `${platform}: ${r.exported} exportadas, ${r.unchanged} sem mudança, ${r.errors} erros (parou por: ${r.stoppedBy}).`,
        );
        state.lastRuns[platform] = {
          at,
          ok: r.errors === 0,
          exported: r.exported,
          error: r.errors > 0 ? `${r.errors} conversa(s) com falha; última: ${r.lastError}` : undefined,
        };
        if (r.errors > 0) allOk = false;
      } catch (err) {
        allOk = false;
        const error = (err as Error).message;
        log.error(`${platform}: ${error}`);
        state.lastRuns[platform] = { at, ok: false, exported: 0, error };
      }
      await persist();
    }
  } finally {
    await ctx.close();
  }
  if (!opts.dryRun) await updateStatusNote(config, currentFailures(config, state, platforms));
  return allOk;
}

program
  .command('sync')
  .description('exporta as conversas novas ou alteradas')
  .option('-p, --platform <plataforma>', 'só uma plataforma', parsePlatform)
  .option('--full', 'percorre tudo, sem parar nas conversas sem mudança (backfill)')
  .option('-l, --limit <n>', 'máximo de conversas abertas por plataforma', parsePositiveInt)
  .option('--dry-run', 'mostra o que faria, sem gravar nada')
  .action(async (opts: SyncCliOptions) => {
    const config = await loadConfig(configFile());
    // O dry-run também trava, porque usa o mesmo perfil do Chrome.
    const ok = await withStateLock(config.stateFile, async () => {
      const state = await loadState(config.stateFile);
      const total = Object.values(state.platforms).reduce((n, convs) => n + Object.keys(convs ?? {}).length, 0);
      log.info(`Config carregada. Estado: ${total} conversas registradas.${opts.dryRun ? ' Modo dry-run.' : ''}`);
      return runSync(config, state, opts);
    });
    if (!ok) process.exitCode = 1;
  });

program
  .command('status')
  .description('mostra quantas conversas há por plataforma, o último sync e os erros')
  .action(async () => {
    const config = await loadConfig(configFile());
    const state = await loadState(config.stateFile);
    for (const p of PLATFORMS) {
      const count = Object.keys(state.platforms[p] ?? {}).length;
      const run = state.lastRuns[p];
      const enabled = config.platforms[p].enabled ? 'habilitada' : 'desabilitada';
      const last = run
        ? `último sync ${run.at}${run.ok ? '' : ` com erro${run.error ? `: ${run.error}` : ''}`}`
        : 'nunca sincronizada';
      console.log(`${p.padEnd(11)} ${String(count).padStart(5)} conversas  ${enabled}, ${last}`);
    }
  });

program
  .command('check')
  .description('extrai uma conversa e imprime o Markdown (diagnóstico, não grava nada)')
  .argument('<plataforma>', 'gemini, claude, chatgpt ou perplexity', parsePlatform)
  .argument('<url>', 'URL da conversa')
  .action(async (platform: Platform, url: string) => {
    const extractor = EXTRACTORS[platform];
    if (!extractor) throw new Error(`${platform}: extrator ainda não implementado.`);
    const config = await loadConfig(configFile());
    // Não mexe no estado, mas usa o mesmo perfil do Chrome que o sync.
    await withStateLock(config.stateFile, async () => {
      const ctx = await launchBrowser({ profileDir: config.profileDir, headless: config.headless });
      try {
        const page = ctx.pages()[0] ?? (await ctx.newPage());
        const id = new URL(url).pathname.split('/').filter(Boolean).pop() ?? url;
        const conv = await extractor.fetchConversation(page, { id, url });
        console.log(`# ${conv.title}\n`);
        if (conv.truncated) console.log('> histórico truncado\n');
        console.log(renderBody(platform, conv));
      } finally {
        await ctx.close();
      }
    });
  });

program.parseAsync().catch((err: unknown) => {
  log.error((err as Error).message);
  process.exitCode = 1;
});
