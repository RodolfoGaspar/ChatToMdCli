# Histórico de mudanças

## Não lançado

### Adicionado

- `scripts/register-task.ps1`, que registra o `sync` diário no Agendador de Tarefas do Windows.
- Nota `_chat2md-status.md` no vault, gravada no fim do `sync` com o erro e a data de cada plataforma que falhou.
- Extrator do Perplexity pela API interna do site (`/rest/thread/...`): um par pergunta/resposta por entrada, citações como notas de rodapé com a numeração reaproveitada para fontes repetidas, Deep Research como resposta do assistente e detecção de mudança pelo hash do Markdown. Conversas no endereço novo `/session/` e no antigo `/search/`.
- Extrator do ChatGPT pela API interna do site: só o ramo ativo, código e saída da análise de dados, citações da busca trocadas pelos links, datas e modelo no frontmatter. Token novo a cada execução e de novo se a API responder 401; espera e tenta de novo quando ela responde 429.
- Extrator do Claude pela API interna: só o ramo ativo de conversas editadas, ferramentas resumidas numa linha, anexos pelo nome, raciocínio de fora e nome do projeto no frontmatter. O sync é incremental por `updated_at` e a paginação da lista respeita `delayMs`.
- Extrator do Gemini: listagem pela barra lateral, histórico completo por rolagem, código, tabelas, fórmulas e relatórios do Deep Research com as fontes usadas.
- `THIRD_PARTY_NOTICES.md`, com o aviso de licença dos seletores adaptados.

### Alterado

- O nome da nota passa a ser só o título da conversa. Se já houver outra nota com o mesmo nome, entra um trecho do id.
- O campo `created` fica em branco quando a plataforma não informa a data de criação.
- As notas já exportadas são convertidas para o novo formato no próximo `sync`. O que estiver abaixo de `<!-- chat2md:fim -->` é preservado.
- Conversas fixadas não contam para a parada após 5 conversas seguidas sem mudança.

### Corrigido

- Dois `sync` ao mesmo tempo não apagam mais as entradas um do outro no arquivo de estado: uma trava (`state.json.lock`) faz o segundo sair com uma mensagem clara. O `check` usa a mesma trava, por causa do perfil do Chrome.
- A gravação tenta de novo quando o Windows segura o arquivo por um instante.

### Limites conhecidos

- Conversas dentro de Gems foram testadas só com dados fictícios.
- O Deep Research do Perplexity foi testado só com dados fictícios: a conta usada nos testes não tinha nenhum.
