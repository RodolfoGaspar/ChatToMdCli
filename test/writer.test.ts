import { readdir, readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildFileName,
  contentHash,
  END_MARKER,
  renderNote,
  sanitizeTitle,
  shortId,
  userTail,
  writeNote,
} from '../src/writer.js';
import { fakeConversation, tempDir } from './helpers.js';

// Meio-dia UTC: cai no mesmo dia em qualquer fuso usual.
const created = new Date('2026-12-10T12:00:00Z');
const exported = new Date('2026-12-18T12:00:00Z');

describe('sanitizeTitle', () => {
  it('remove caracteres proibidos no Windows', () => {
    expect(sanitizeTitle('a\\b/c:d*e?f"g<h>i|j')).toBe('a b c d e f g h i j');
  });

  it('remove caracteres de controle e espaços repetidos', () => {
    expect(sanitizeTitle('  um\tdois\n\ntrês  ')).toBe('um dois três');
  });

  it('limita a 80 caracteres', () => {
    expect(sanitizeTitle('x'.repeat(200))).toHaveLength(80);
  });

  it('não corta emoji no meio', () => {
    const t = sanitizeTitle('😀'.repeat(100));
    expect(Array.from(t)).toHaveLength(80);
    expect(t).not.toMatch(/[\uD800-\uDBFF]$/);
  });

  it('tira ponto e espaço do fim', () => {
    expect(sanitizeTitle('Título... ')).toBe('Título');
  });

  it('usa um título padrão quando sobra nada', () => {
    expect(sanitizeTitle('???')).toBe('Sem título');
    expect(sanitizeTitle('')).toBe('Sem título');
  });
});

describe('shortId / buildFileName', () => {
  it('ignora o prefixo c_ e pega 8 caracteres', () => {
    expect(shortId('c_3f9a1b2e7d6c')).toBe('3f9a1b2e');
  });

  it('remove hífens de uuids', () => {
    expect(shortId('0a1b2c3d-4e5f-6789-abcd-ef0123456789')).toBe('0a1b2c3d');
  });

  it('usa só o título, com o id curto quando pedido', () => {
    expect(buildFileName('Plano: viagem?')).toBe('Plano viagem.md');
    expect(buildFileName('Plano: viagem?', 'c_3f9a1b2e7d6c')).toBe('Plano viagem (3f9a1b2e).md');
  });
});

describe('renderNote', () => {
  it('gera frontmatter, mensagens e marcador', () => {
    const note = renderNote({ platform: 'gemini', conv: fakeConversation(), createdAt: created, exportedAt: exported });
    expect(note.startsWith('---\ntitle: "Plano de viagem"\nplatform: "gemini"\n')).toBe(true);
    expect(note).toContain('conversation_id: "c_3f9a1b2e7d6c5b4a"');
    expect(note).toContain('messages: 2');
    expect(note).toContain('model: "modelo-ficticio"');
    expect(note).toContain('tags: ["ai", "ai/gemini"]');
    expect(note).toContain('## 🧑 Você\n\nPergunta de exemplo?');
    expect(note).toContain('## 🤖 Gemini\n\nResposta de **exemplo**.');
    expect(note.endsWith(`${END_MARKER}\n`)).toBe(true);
    expect(note).not.toContain('chat2md_truncated');
  });

  it('deixa created em branco quando a plataforma não informa a data', () => {
    const note = renderNote({ platform: 'gemini', conv: fakeConversation(), exportedAt: exported });
    expect(note).toMatch(/^created:$/m);
    expect(note).toMatch(/^exported: "2026-12-18T/m);
  });

  it('marca nota truncada', () => {
    const note = renderNote({
      platform: 'claude',
      conv: fakeConversation({ truncated: true }),
      createdAt: created,
      exportedAt: exported,
    });
    expect(note).toContain('chat2md_truncated: true');
  });

  it('escapa aspas no título do frontmatter', () => {
    const note = renderNote({
      platform: 'gemini',
      conv: fakeConversation({ title: 'Ele disse "oi"' }),
      createdAt: created,
      exportedAt: exported,
    });
    expect(note).toContain('title: "Ele disse \\"oi\\""');
  });
});

describe('contentHash', () => {
  it('não depende da data de exportação e muda com o conteúdo', () => {
    const a = contentHash('gemini', fakeConversation());
    expect(contentHash('gemini', fakeConversation())).toBe(a);
    expect(contentHash('gemini', fakeConversation({ title: 'Outro' }))).not.toBe(a);
    expect(
      contentHash('gemini', fakeConversation({ messages: [{ role: 'user', markdown: 'diferente' }] })),
    ).not.toBe(a);
  });
});

describe('userTail', () => {
  it('devolve o que está abaixo do marcador', () => {
    expect(userTail(`corpo\n${END_MARKER}\n\nminha nota\n`)).toBe('\nminha nota\n');
  });

  it('aceita CRLF', () => {
    expect(userTail(`corpo\r\n${END_MARKER}\r\nnota\r\n`)).toBe('nota\r\n');
  });

  it('vazio sem marcador', () => {
    expect(userTail('sem marcador')).toBe('');
  });
});

describe('writeNote', () => {
  const base = { platform: 'gemini' as const, folder: 'AI/gemini', createdAt: created, exportedAt: exported };

  it('grava a nota na pasta da plataforma', async () => {
    const vault = await tempDir();
    const r = await writeNote({ ...base, vaultPath: vault, conv: fakeConversation() });
    expect(r).toEqual({ file: 'AI/gemini/Plano de viagem.md', renamed: false });
    const text = await readFile(path.join(vault, r.file), 'utf8');
    expect(text).toContain('Pergunta de exemplo?');
  });

  it('preserva o texto do usuário abaixo do marcador ao regravar', async () => {
    const vault = await tempDir();
    const { file } = await writeNote({ ...base, vaultPath: vault, conv: fakeConversation() });
    const abs = path.join(vault, file);
    await writeFile(abs, `${await readFile(abs, 'utf8')}\nMinha anotação.\n`);

    const conv = fakeConversation({
      messages: [...fakeConversation().messages, { role: 'user', markdown: 'Nova pergunta' }],
    });
    await writeNote({ ...base, vaultPath: vault, conv, previousFile: file });

    const text = await readFile(abs, 'utf8');
    expect(text).toContain('Nova pergunta');
    expect(text).toContain(`${END_MARKER}\n\nMinha anotação.\n`);
    expect(text.split(END_MARKER)).toHaveLength(2);
  });

  it('renomeia a nota quando o título muda, mantendo as anotações', async () => {
    const vault = await tempDir();
    const first = await writeNote({ ...base, vaultPath: vault, conv: fakeConversation() });
    const firstAbs = path.join(vault, first.file);
    await writeFile(firstAbs, `${await readFile(firstAbs, 'utf8')}Anotação.\n`);

    const r = await writeNote({
      ...base,
      vaultPath: vault,
      conv: fakeConversation({ title: 'Viagem ao litoral' }),
      previousFile: first.file,
    });

    expect(r).toEqual({ file: 'AI/gemini/Viagem ao litoral.md', renamed: true });
    const files = await readdir(path.join(vault, 'AI/gemini'));
    expect(files).toEqual(['Viagem ao litoral.md']);
    expect(await readFile(path.join(vault, r.file), 'utf8')).toContain('Anotação.');
  });

  it('não sobrescreve outra conversa com o mesmo título', async () => {
    const vault = await tempDir();
    const a = await writeNote({ ...base, vaultPath: vault, conv: fakeConversation() });
    const other = fakeConversation({ id: 'c_aaaabbbbccccdddd', title: 'Plano de Viagem' });
    const b = await writeNote({ ...base, vaultPath: vault, conv: other });
    expect(b.file).toBe('AI/gemini/Plano de Viagem (aaaabbbb).md');

    // Regravar mantém cada uma no seu arquivo.
    const again = await writeNote({ ...base, vaultPath: vault, conv: other, previousFile: b.file });
    expect(again).toEqual({ file: b.file, renamed: false });
    expect(await readFile(path.join(vault, a.file), 'utf8')).toContain('c_3f9a1b2e7d6c5b4a');
  });

  it('não sobrescreve uma nota do usuário com o mesmo nome', async () => {
    const vault = await tempDir();
    await mkdir(path.join(vault, 'AI/gemini'), { recursive: true });
    await writeFile(path.join(vault, 'AI/gemini/Plano de viagem.md'), 'nota minha');
    const r = await writeNote({ ...base, vaultPath: vault, conv: fakeConversation() });
    expect(r.file).toBe('AI/gemini/Plano de viagem (3f9a1b2e).md');
    expect(await readFile(path.join(vault, 'AI/gemini/Plano de viagem.md'), 'utf8')).toBe('nota minha');
  });

  it('reconhece a própria nota mesmo sem o estado', async () => {
    const vault = await tempDir();
    const first = await writeNote({ ...base, vaultPath: vault, conv: fakeConversation() });
    const again = await writeNote({ ...base, vaultPath: vault, conv: fakeConversation() });
    expect(again.file).toBe(first.file);
  });

  it('aceita mudança só de maiúsculas no título', async () => {
    const vault = await tempDir();
    const first = await writeNote({ ...base, vaultPath: vault, conv: fakeConversation() });
    const conv = fakeConversation({ title: 'Plano de Viagem' });
    const r = await writeNote({ ...base, vaultPath: vault, conv, previousFile: first.file });
    expect(r).toEqual({ file: 'AI/gemini/Plano de Viagem.md', renamed: true });
    expect(await readdir(path.join(vault, 'AI/gemini'))).toEqual(['Plano de Viagem.md']);
  });

  it('não deixa arquivo .tmp para trás', async () => {
    const vault = await tempDir();
    await writeNote({ ...base, vaultPath: vault, conv: fakeConversation() });
    const files = await readdir(path.join(vault, 'AI/gemini'));
    expect(files.some((f) => f.endsWith('.tmp'))).toBe(false);
  });

  it('em dry-run não grava nem renomeia nada', async () => {
    const vault = await tempDir();
    await mkdir(path.join(vault, 'AI/gemini'), { recursive: true });
    const old = 'AI/gemini/2026-12-10 Antigo (3f9a1b2e).md';
    await writeFile(path.join(vault, old), 'antigo');

    const r = await writeNote({ ...base, vaultPath: vault, conv: fakeConversation(), previousFile: old, dryRun: true });
    expect(r.renamed).toBe(true);
    expect(await readdir(path.join(vault, 'AI/gemini'))).toEqual(['2026-12-10 Antigo (3f9a1b2e).md']);
  });
});
