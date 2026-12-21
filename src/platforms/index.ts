import { chatgpt } from './chatgpt/index.js';
import { claude } from './claude/index.js';
import { gemini } from './gemini/index.js';
import { perplexity } from './perplexity/index.js';
import type { Extractor, Platform } from './types.js';

/** Extratores implementados. Cada fase acrescenta a sua plataforma aqui. */
export const EXTRACTORS: Partial<Record<Platform, Extractor>> = { gemini, claude, chatgpt, perplexity };

export const HOMES: Record<Platform, string> = {
  gemini: 'https://gemini.google.com/app',
  claude: 'https://claude.ai/new',
  chatgpt: 'https://chatgpt.com/',
  perplexity: 'https://www.perplexity.ai/library',
};
