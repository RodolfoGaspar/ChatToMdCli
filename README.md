# ChatToMdCli

`chat2md` é uma ferramenta de linha de comando que exporta as **suas próprias** conversas do Gemini, Claude, ChatGPT e Perplexity como notas Markdown num vault do Obsidian (ou em qualquer pasta).

Ela abre um Chrome local com um perfil dedicado em que você já fez login, lê as conversas da sua conta e grava cada uma em um arquivo `.md` com frontmatter. Um arquivo de estado garante que só as conversas novas ou alteradas sejam regravadas.

> **Status:** em desenvolvimento. Os extratores do Gemini, do Claude, do ChatGPT e do Perplexity estão implementados.

## Avisos importantes

- **Somente os seus dados.** A ferramenta serve apenas para exportar conversas da sua própria conta. Não a use para acessar contas ou dados de terceiros.
- **Sem afiliação.** Este projeto não tem afiliação, endosso ou patrocínio do Google, da Anthropic, da OpenAI nem da Perplexity. Os nomes dos produtos pertencem aos respectivos donos.
- **Termos de uso.** Os termos dessas plataformas restringem o acesso automatizado. A ferramenta foi pensada para uso pessoal e de baixo volume: uma conversa por vez, com pausas aleatórias entre as requisições e um limite por execução. Avalie você mesmo se o uso é adequado à sua situação. O uso é por sua conta e risco.
- **Endpoints não documentados.** Alguns extratores usam endpoints internos que os próprios sites usam e que não são documentados. Eles podem mudar ou quebrar sem aviso.
- **Seus dados ficam na sua máquina.** O perfil do navegador (com os cookies de login) e o arquivo de estado ficam em `%LOCALAPPDATA%\chat2md`, fora do repositório. Nada é enviado a terceiros.

## Requisitos

- Windows com o Google Chrome instalado
- Node.js 22 ou mais recente

## Instalação

```powershell
git clone https://github.com/RodolfoGaspar/ChatToMdCli.git
cd ChatToMdCli
npm install
npm run build
```

## Configuração

Copie `chat2md.config.example.json` para `chat2md.config.json` e ajuste `vaultPath`. O `chat2md.config.json` é ignorado pelo git.

## Uso

```text
chat2md login                       # abre o Chrome normal no perfil dedicado para você fazer login
chat2md sync [--platform gemini] [--full] [--limit 20] [--dry-run]
chat2md status                      # conversas por plataforma, último sync e erros
chat2md check <platform> <url>      # extrai uma conversa e imprime o Markdown (diagnóstico)
```

Cada nota leva o título da conversa (`Título.md`). Se já houver outra nota com o mesmo nome, entra um trecho do id: `Título (3f9a1b2e).md`. O que você escrever abaixo da linha `<!-- chat2md:fim -->` é preservado.

Feche a janela aberta pelo `login` antes de rodar o `sync`: dois Chromes não podem usar o mesmo perfil ao mesmo tempo.

Só um `sync` ou `check` roda por vez. Enquanto um deles está em andamento, uma trava (`state.json.lock`, ao lado do arquivo de estado) faz o segundo sair com erro, sem alterar nada. Se uma execução for interrompida, a próxima reconhece a trava abandonada e a remove.

### Avisos de falha

Se alguma plataforma falhar (sessão expirada ou site alterado, por exemplo), o `sync` grava a nota `_chat2md-status.md` com o erro e a data. Ela fica na pasta acima das pastas das plataformas: com o `outputFolder` padrão, `AI/_chat2md-status.md`. Quando as falhas são resolvidas, o próximo `sync` atualiza a nota. O `--dry-run` não mexe nela.

## Agendamento no Windows

`scripts/register-task.ps1` registra a tarefa "chat2md sync" no Agendador de Tarefas, para rodar todo dia às 23:00:

```powershell
npm run build
powershell -ExecutionPolicy Bypass -File scripts\register-task.ps1 -WhatIf      # só mostra o que faria
powershell -ExecutionPolicy Bypass -File scripts\register-task.ps1 -At 21:30    # registra em outro horário
```

- A tarefa roda só com você conectado ao Windows, porque o Chrome abre uma janela. Se o PC estava desligado no horário, ela roda depois.
- Ela usa a pasta em que o repositório está. Se você mover a pasta ou o Node.js, rode o script de novo.
- A saída fica em `%LOCALAPPDATA%\chat2md\sync.log`.
- Se outro `sync` estiver rodando no horário, o agendado sai com erro (registrado no `sync.log`) e tenta de novo só no dia seguinte.
- Para remover: `Unregister-ScheduledTask -TaskName "chat2md sync"`.

## Limitações

- Exporta só o ramo ativo de conversas com mensagens editadas.
- Imagens, anexos e blocos de raciocínio não são baixados na primeira versão.
- Gemini:
  - não mostra datas na página, então o campo `created` fica em branco;
  - o nome do Gem não é exportado;
  - relatórios do Deep Research entram no fim da nota, com a lista de fontes usadas, mas sem a numeração das citações no texto;
  - documentos do Canvas e áudios aparecem só como uma marca com o título.
- Claude:
  - usa a API interna JSON que o próprio claude.ai usa, chamada de dentro da página logada;
  - chamadas de ferramentas (busca na web, leitura de páginas, conectores) aparecem como uma linha `> 🔧 …`, sem o resultado;
  - anexos e imagens aparecem só pelo nome (`> 📎 arquivo.pdf`);
  - o raciocínio do modelo (thinking) não é exportado;
  - conversas de Projetos levam o nome do projeto no campo `project` do frontmatter.
- ChatGPT:
  - imagens enviadas e geradas viram só um marcador (`![imagem enviada]()`, `![imagem gerada]()`);
  - citações da busca na web viram links entre parênteses; os resultados da busca não entram;
  - da análise de dados entram o código e a saída de texto; os gráficos viram marcador de imagem;
  - documentos do Canvas e conversas arquivadas não são exportados;
  - o nome do projeto ou do GPT não é exportado.
- Perplexity:
  - usa a API interna JSON que o próprio perplexity.ai usa (`/rest/thread/...`), chamada de dentro da página logada;
  - cada pergunta e a sua resposta viram um par na nota; os passos de pesquisa e as perguntas relacionadas não entram;
  - citações viram notas de rodapé `[^n]` com o link da fonte, e uma fonte repetida usa sempre o mesmo número; fontes não citadas não entram;
  - o título é a primeira pergunta, limitada a 60 caracteres;
  - relatórios do Deep Research entram como uma resposta comum;
  - a mudança é detectada pelo conteúdo, então o `sync` abre cada conversa recente até achar 5 seguidas sem mudança;
  - imagens, vídeos e anexos não são exportados.
- Mudanças de layout ou de API nas plataformas podem quebrar um extrator até que ele seja atualizado.

## Licença

[MIT](LICENSE). Partes do código podem ser adaptadas de projetos de terceiros. Os avisos de licença ficam em `THIRD_PARTY_NOTICES.md`.
