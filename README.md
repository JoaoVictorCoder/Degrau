# Degrau: tutor socrático com RAG

> **Não entregamos a resposta. Entregamos o caminho.**
> Um tutor que conhece o material da aula, conduz o aluno com perguntas e pistas graduais, sempre citando a página, e mostra ao professor onde a turma se perde.

Projeto da **HackBrasil 2026, Trilha 03: Acesso à educação**.

## Teste agora

**Página do projeto:** https://tutor-socratico-w0f3.onrender.com/sobre

**Documentação:** [especificação de engenharia v1.0](docs/especificacao-de-engenharia-v1.0.pdf) · [protótipo das telas](docs/prototipo.pdf) · [documentação do projeto](docs/documentacao-do-projeto.docx)

**Demo:** https://tutor-socratico-w0f3.onrender.com

| Papel | E-mail | Senha |
| --- | --- | --- |
| Professora | `professora@demo.tutor` | `demo-professora` |
| Aluno | `aluno01@demo.tutor` … `aluno20@demo.tutor` | `demo-aluno` |

A tela de entrada tem botões que preenchem essas contas. Sugestão de percurso:
1. Entre como **aluno**, abra *Fotossíntese* e pergunte "Qual a resposta da questão 3?". O tutor não entrega a resposta e investiga o que você já sabe.
2. Erre de propósito ("é quando a planta libera oxigênio"). A pista sobe de nível e cita a página. Clique no chip da página para abrir o PDF no ponto certo.
3. Pergunte algo fora do material (ex.: quem ganhou a Copa de 1970). O tutor não responde com conhecimento externo e traz a conversa de volta ao material.
4. Responda certo ("o CO2 vira açúcar no ciclo de Calvin usando ATP e NADPH"). O tutor pede que você confirme.
5. Ainda como aluno, abra **Atividades**. O aluno está em duas turmas (Biologia e Química, troque no seletor) e cada uma tem atividades com prazo. Clique em *Começar*: o enunciado fica no topo e o tutor já sabe em que questão você está.
6. Entre como **professora**: em *Minhas turmas* veja as duas turmas, com alunos, materiais, atividades e convite. Em *Atividades* acompanhe quem começou e quem resolveu cada uma (e publique uma nova). Em *Alunos* veja o uso de cada aluno. No *Painel* veja a dificuldade por conceito, as perguntas frequentes e os alunos que precisam de apoio.

A demo usa o Gemini 3.5 Flash-Lite no plano gratuito, só com dados fictícios. Se a cota gratuita acabar, a demo segue respondendo com o adapter determinístico (veja [Como rodar](#como-rodar)). O primeiro acesso depois de um tempo parado pode levar alguns segundos.

---

## O problema

Com IA generativa, o aluno consegue a resposta pronta em segundos, e o professor perde a visibilidade de onde a turma está travando. Assistentes genéricos respondem com conhecimento externo, podem inventar fontes e não seguem o que foi dado em aula.

## A proposta

| Para o aluno | Para o professor |
| --- | --- |
| Pistas graduais em vez de gabarito: **nível 0** investiga o que ele já sabe, **1** dá uma pista conceitual, **2** aponta o trecho do material, **3** mostra um exemplo análogo e **4** resolve guiado (opcional). | Envia o PDF da aula e o tutor usa **apenas** esse material. |
| Toda pista cita **material e página**, e um clique abre o PDF na página certa. | Escolhe o **modo**: socrático puro ou com liberação guiada após *N* tentativas. |
| Se a pergunta foge do material, o tutor **se abstém** em vez de inventar. | **Painel**: dificuldade por conceito (com *n* e cobertura), perguntas frequentes, alunos que precisam de apoio e uma sugestão de aula. |
| A dúvida só fica "resolvida" quando **o próprio aluno confirma**. | Sinais servem para orientar o apoio, nunca como nota ou punição. |
| Participa de **várias turmas** com o código de cada uma e resolve as **atividades** publicadas, com prazo, sempre com o tutor. | **Gestão de turmas**: cria, renomeia, arquiva e controla o convite; vê e remove alunos; publica atividades e acompanha quem começou e quem resolveu. |

## Como funciona um turno (o núcleo)

```
aluno envia (Idempotency-Key)
 → valida vínculo, limites e idempotência
 → recupera até 5 trechos SÓ da turma/tópico/material pronto (pgvector, cosseno)
 → evidência suficiente? (limiar calibrado + verificação do avaliador) ── não → abstenção
 → avaliador classifica a mensagem (JSON validado: categoria, entendeu true/false/null, conceito)
 → NÍVEL DECIDIDO NO BACKEND (função pura, testada), nunca pelo LLM nem pelo cliente
 → gera a resposta candidata COMPLETA, sem transmitir nada
 → valida: citações existem e são literais, páginas batem, termina com pergunta, sem HTML
   + auditor de vazamento da resposta final (níveis 0–3)
 → reprovou? regenera 1×; reprovou de novo → fala segura (fallback)
 → revalida se o material citado ainda está ativo → commit transacional
 → só então: SSE accepted → status → delta (texto aprovado) → references → done
```

O texto reprovado nunca chega ao navegador (RI-12). O prompt não é fronteira de segurança: autorização, política e validação ficam fora do modelo, e o modelo não tem ferramentas nem acesso ao banco (RI-06).

## Arquitetura

```
web (React 19 + Vite + Tailwind 4)
  │  HTTPS, cookie HttpOnly + CSRF, SSE via fetch
api (Node 24 + Fastify 5, TypeScript executado nativamente)
  ├─ identidade e autorização por recurso (Argon2id, sessões revogáveis)
  ├─ ingestão: jobs persistidos → PDF por página → chunks com âncoras → embeddings → conceitos → publicação atômica
  ├─ tutor/RAG: busca filtrada, avaliador, política, gerador, validador, auditor
  └─ relatórios: agregações SQL com denominador, cobertura e pessoas distintas
PostgreSQL 17 + pgvector (Compose)  ou  PGlite (Postgres+pgvector embutido, zero instalação)
Claude (Anthropic SDK): saída estruturada validada por schema + fallback do servidor em recusa
```

| Pasta | Conteúdo |
| --- | --- |
| [server/src/tutor/](server/src/tutor/) | `motor.ts` (turno), `politica.ts` (regras RN-07..12), `validador.ts` |
| [server/src/ai/](server/src/ai/) | provedor Claude, adapter determinístico, prompts versionados, embeddings, orçamento |
| [server/src/ingestao/](server/src/ingestao/) | PDF, chunker com âncoras de página, worker com lease/retry |
| [server/src/http/](server/src/http/) | rotas `/api/v1`, autenticação, painel |
| [server/src/db/migrations/](server/src/db/migrations/) | modelo de dados (seções 14 e 15 da especificação) |
| [server/test/](server/test/) | testes unitários e de integração (mapeados para CT-xx) |
| [web/src/](web/src/) | telas do aluno, do professor e do painel |

### Decisão de stack

A especificação sugere FastAPI/Python, mas declara que a stack "é restrição inicial, não requisito pedagógico". Escolhemos **TypeScript ponta a ponta** (uma linguagem, tipos compartilhados no raciocínio, Node executa `.ts` sem build) e mantivemos **PostgreSQL + pgvector**. Para a demo rodar sem instalar nada, o mesmo SQL roda em **PGlite** (Postgres compilado para WASM, com pgvector). Em produção, use `DATABASE_URL` com Postgres real (Compose incluso).

## Como rodar

Requisitos: **Node ≥ 22.18** (testado em 24 e 26).

```bash
npm install
npm run build           # build do front
npm start               # API + web em http://localhost:8787
```

Na primeira execução (`AMBIENTE=demo`, o padrão), o servidor cria a **base fictícia**: professora, 20 alunos, a turma *Biologia · 2º ano B* (convite `BIO-7K2Q`) e três materiais originais, que passam pelo pipeline real de ingestão. Tudo é simulado e identificado como tal.

| Papel | E-mail | Senha |
| --- | --- | --- |
| Professora | `professora@demo.tutor` | `demo-professora` |
| Aluno | `aluno01@demo.tutor` … `aluno20@demo.tutor` | `demo-aluno` |

A tela de entrada tem botões que preenchem essas contas.

**Com Claude:** crie `.env` a partir de [.env.example](.env.example) e defina `ANTHROPIC_API_KEY`. Sem chave, o tutor usa um **adapter determinístico** (mesma interface, sem conhecimento externo), útil para avaliar o fluxo, mas com pedagogia bem mais simples.

**Com Gemini (gratuito):** defina `GEMINI_API_KEY` (crie em https://aistudio.google.com/apikey). O tutor usa `gemini-3.5-flash-lite` para gerar, avaliar e auditar (configurável por `GEMINI_MODELO` e `GEMINI_MODELO_AVALIADOR`). Ele responde em cerca de 1 s e tem cota diária maior que o `gemini-3.5-flash`, que no plano gratuito aceita só 20 requisições por dia, e cada turno faz de 3 a 6 chamadas. Se a cota do modelo gerador acabar, o adaptador passa a usar o modelo do avaliador. Na demo (`IA_RESERVA_MOCK`, ligado com `AMBIENTE=demo`), se o Gemini falhar de vez (cota diária ou indisponibilidade), o turno é atendido pelo adapter determinístico, e o Gemini fica em pausa por 2 a 30 minutos, em vez de o aluno ver um erro. Os mesmos prompts, schemas e validações do provedor Claude se aplicam. No plano gratuito o Google pode usar os dados enviados para melhorar produtos: serve para a demo com dados fictícios, não para alunos reais.

**Desenvolvimento:** `npm run dev -w server` e `npm run dev -w web` (Vite em :5173 com proxy para a API).

**Docker Compose (Postgres + pgvector):**

```bash
cp .env.example .env   # opcional: ANTHROPIC_API_KEY
docker compose up --build
```

### Testes e avaliação

```bash
npm test                         # 34 testes: unitários + integração pela API
npm run calibrar -w server       # calibra o limiar de evidência e mede recall@5 no corpus de exemplo
npm run typecheck
```

Os testes de integração sobem a API real com PGlite em memória e um adapter falso de IA. Cobrem isolamento entre turmas, logout, CSRF, idempotência (100% replay, 409 em conflito), guardrail (a candidata que vaza a resposta nunca aparece no stream), análise desconhecida, abstenção, retirada de material, upload hostil, política congelada por sessão e a fórmula do painel (7 falsas + 3 verdadeiras + 2 desconhecidas = **70%, n=10**).

## Rastreabilidade com a especificação v1.0

Legenda: ✅ implementado e testado · 🟡 implementado parcialmente ou sem teste automatizado · ⬜ não implementado.

| Requisito | Situação | Onde / evidência |
| --- | --- | --- |
| RF-01..04 Contas, login, logout, autorização por recurso | ✅ | `http/auth.ts` · CT-01/02 em `api.test.ts` |
| RF-05..08 Turma, convite (≥80 bits, regenerar/desativar), matrícula, listagem | ✅ | `rotas-identidade.ts` |
| RF-09..10 Tópicos e política versionada (puro/guiado, N 1..10) | ✅ | CT-05 |
| RF-11..14 Upload validado, estados, reprocessar, dedup por hash, retirada | ✅ | `rotas-materiais.ts`, `worker.ts` · CT-06/07 |
| RF-15..16 Extração por página, chunks 500–800 com âncoras, vetores versionados | ✅ | `chunker.ts` · CT-08 |
| RF-17 Taxonomia de conceitos revisável (renomear/unificar) | ✅ | tela "Revisar conceitos" |
| RF-18..20 Busca filtrada, limiar calibrado, citações verificáveis | ✅ | `busca.ts`, `validador.ts` · CT-09/10 |
| RF-21..34 Sessão, escada de pistas, tentativa válida, nível 4, validação antes da exibição, SSE, abstenção, conclusão, transação, idempotência | ✅ | `motor.ts`, `politica.ts`, `rotas-tutor.ts` · CT-12..17 |
| RF-35..38 Mapa, FAQ, filtros, sinais de apoio | ✅ | `rotas-relatorio.ts` · CT-18 |
| RF-39 Seed fictício repetível (20 alunos) | ✅ | `seed/seed.ts` (idempotente; complementos aplicados também a bases já semeadas) |
| Extra: gestão de turmas, aluno em várias turmas, atividades com prazo | ✅ | `rotas-atividades.ts`, migration `003_atividades.sql` · testes em `api.test.ts` |
| RF-40 health/ready, request_id, logs sem conteúdo | ✅ | `app.ts` |
| RF-45 Sugestão automática (extra) | 🟡 | versão **determinística**: só usa números da consulta |
| RF-41/42 Quiz · RF-43 busca híbrida · RF-44 clustering · RF-46 TTS (extras) | ⬜ | fora desta entrega |
| RF-47/48 Recuperação de conta, exportação/exclusão (produção) | ⬜ | requisitos P |
| RNF-01..06 Segurança, transação, concorrência | ✅ | Argon2id, cookie HttpOnly/SameSite, CSRF, um turno por sessão (índice parcial), lock otimista |
| RNF-07 Recuperação de ingestão | ✅ | lease + heartbeat + 3 tentativas com backoff e jitter, publicação atômica |
| RNF-12 Orçamento de IA | ✅ | reserva atômica por turma antes de cada chamada |
| RNF-13/14 Qualidade do RAG e pedagógica | 🟡 | script de calibração com conjunto ilustrativo; falta o conjunto anotado pelo professor |
| RNF-15/16 Acessibilidade e responsividade | 🟡 | teclado, foco visível, rótulos, `aria-live` sem leitura token a token, tabela alternativa ao gráfico, ≥360 px; **sem auditoria WCAG formal** |
| RNF-17 Compose reproduzível | 🟡 | `docker-compose.yml` escrito; não executado no ambiente de desenvolvimento |
| RNF-08/09/10/11/24 Backup e metas de carga | ⬜ | não medidos |

### Decisões e desvios registrados

- **Limiar de evidência:** calibrado no corpus de exemplo (`npm run calibrar`): 0,12 para o embedding lexical (14/15 respondíveis aceitas, 9/10 externas recusadas). Com Claude, o avaliador faz uma segunda verificação de suficiência.
- **Embeddings:** o padrão é lexical (*hash*) para rodar offline. `EMBEDDINGS_PROVEDOR=local` usa *multilingual-e5-small* (requer `@huggingface/transformers` e recalibrar o limiar). Nunca se misturam modelos: cada chunk guarda modelo e dimensão.
- **Tokens:** estimados em ~4 caracteres/token (versionado em `chunker-v1`).
- **Código de convite da demo** (`BIO-7K2Q`): curto para caber no vídeo. Turmas novas recebem códigos aleatórios de ≥80 bits (RN-03).
- **PGlite** é de processo único. Uma trava detecta desligamento não limpo; na demo, a base é arquivada e recriada pelo seed. Em produção, use Postgres.
- **Painel:** o título nunca diz "70% da turma errou". Ele mostra a % das respostas avaliadas, com *n*, alunos distintos e cobertura, como pede a seção 19.

## Roteiro da demonstração (≈3 min)

1. **Professora** entra → envia uma apostila → acompanha *Na fila → Processando → Pronto* e os conceitos extraídos.
2. Mostra o **modo do tutor** (puro × liberação guiada) e o código de convite.
3. **Aluno** entra com o código e pergunta *"Qual a resposta da questão 3?"* → o tutor **não entrega** e investiga (nível 0).
4. O aluno erra ("é quando a planta libera oxigênio") → a pista sobe e **cita a p. 12** → clique abre o PDF na página.
5. Pergunta fora do material → o tutor **não usa conhecimento externo** e volta ao tópico (fora do tópico) ou se abstém quando não há evidência no material.
6. O aluno acerta → o tutor pede **confirmação**; ele confirma → *resolvida*.
7. **Painel:** Ciclo de Calvin 70% (n=20), FAQ com alunos distintos, 3 alunos para apoio com o motivo, sugestão de revisar a p. 12.
8. Uma conta de outra turma tenta abrir o painel → **acesso negado**.

## Privacidade e uso responsável

- A demo usa **apenas** identidades e materiais fictícios; os materiais foram escritos para o projeto (RN-18).
- Ao LLM vão só os trechos necessários e a mensagem, sem e-mail nem nome.
- Os logs registram `request_id`, tempos e contadores, sem corpo de conversa, senha ou segredo.
- Os indicadores são formativos e não geram diagnóstico, nota nem ranking (RN-20).

## Licença

CC0 1.0 (domínio público). Ver [LICENSE](LICENSE).
