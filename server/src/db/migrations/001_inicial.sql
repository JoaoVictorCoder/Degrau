-- Modelo lógico (seções 14 e 15 da especificação).
-- IDs externos em UUID; datas em UTC; páginas em base 1; booleanos
-- desconhecidos usam NULL, nunca false por padrão.
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE usuarios (
  id uuid PRIMARY KEY,
  nome text NOT NULL CHECK (length(nome) BETWEEN 1 AND 120),
  email_normalizado text NOT NULL UNIQUE,
  senha_hash text NOT NULL,
  papel text NOT NULL CHECK (papel IN ('aluno', 'professor')),
  status text NOT NULL DEFAULT 'ativo' CHECK (status IN ('ativo', 'bloqueado')),
  ficticio boolean NOT NULL DEFAULT false,
  criado_em timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessoes_auth (
  id uuid PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  csrf_token text NOT NULL,
  usuario_id uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  criada_em timestamptz NOT NULL DEFAULT now(),
  ultimo_uso_em timestamptz NOT NULL DEFAULT now(),
  expira_em timestamptz NOT NULL,
  revogada_em timestamptz
);
CREATE INDEX sessoes_auth_usuario ON sessoes_auth (usuario_id);

CREATE TABLE turmas (
  id uuid PRIMARY KEY,
  nome text NOT NULL CHECK (length(nome) BETWEEN 1 AND 120),
  disciplina text NOT NULL CHECK (length(disciplina) BETWEEN 1 AND 120),
  professor_id uuid NOT NULL REFERENCES usuarios(id),
  fuso text NOT NULL DEFAULT 'America/Sao_Paulo',
  convite_codigo text,
  convite_hash text UNIQUE,
  convite_ativo boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'ativa' CHECK (status IN ('ativa', 'arquivada')),
  demo boolean NOT NULL DEFAULT false,
  politica_atual_id uuid,
  criada_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX turmas_professor ON turmas (professor_id);

-- Política imutável e versionada (RN-13).
CREATE TABLE politica_versoes (
  id uuid PRIMARY KEY,
  turma_id uuid NOT NULL REFERENCES turmas(id) ON DELETE CASCADE,
  versao integer NOT NULL,
  modo text NOT NULL CHECK (modo IN ('puro', 'guiado')),
  n integer NOT NULL CHECK (n BETWEEN 1 AND 10),
  versao_prompt text NOT NULL,
  versao_schema text NOT NULL,
  versao_validador text NOT NULL,
  criada_por uuid REFERENCES usuarios(id),
  criada_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (turma_id, versao),
  UNIQUE (id, turma_id)
);
ALTER TABLE turmas ADD CONSTRAINT turmas_politica_fk
  FOREIGN KEY (politica_atual_id) REFERENCES politica_versoes(id) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE matriculas (
  turma_id uuid NOT NULL REFERENCES turmas(id) ON DELETE CASCADE,
  aluno_id uuid NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'ativa' CHECK (status IN ('ativa', 'inativa')),
  criada_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (turma_id, aluno_id)
);
CREATE INDEX matriculas_aluno ON matriculas (aluno_id);

CREATE TABLE topicos (
  id uuid PRIMARY KEY,
  turma_id uuid NOT NULL REFERENCES turmas(id) ON DELETE CASCADE,
  nome text NOT NULL CHECK (length(nome) BETWEEN 1 AND 120),
  ativo boolean NOT NULL DEFAULT true,
  criado_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, turma_id)
);
CREATE INDEX topicos_turma ON topicos (turma_id);

CREATE TABLE materiais (
  id uuid PRIMARY KEY,
  turma_id uuid NOT NULL,
  topico_id uuid NOT NULL,
  titulo text NOT NULL CHECK (length(titulo) BETWEEN 1 AND 200),
  storage_key text NOT NULL,
  hash text NOT NULL,
  versao integer NOT NULL DEFAULT 1,
  status text NOT NULL CHECK (status IN ('recebido', 'processando', 'pronto', 'erro', 'retirado')),
  etapa text,
  paginas integer,
  tamanho integer NOT NULL,
  erro_codigo text,
  erro_mensagem text,
  pipeline_versao text NOT NULL,
  embedding_modelo text,
  embedding_dim integer,
  criado_por uuid REFERENCES usuarios(id),
  criado_em timestamptz NOT NULL DEFAULT now(),
  pronto_em timestamptz,
  retirado_em timestamptz,
  FOREIGN KEY (topico_id, turma_id) REFERENCES topicos(id, turma_id)
);
CREATE INDEX materiais_turma_topico ON materiais (turma_id, topico_id, status);
-- Deduplicação: hash + turma + tópico + versão de pipeline (RF-13).
CREATE UNIQUE INDEX materiais_dedup ON materiais (turma_id, topico_id, hash, pipeline_versao)
  WHERE status <> 'retirado';

CREATE TABLE jobs_ingestao (
  id uuid PRIMARY KEY,
  material_id uuid NOT NULL REFERENCES materiais(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('pendente', 'executando', 'concluido', 'erro')),
  etapa text NOT NULL DEFAULT 'recebido',
  tentativas integer NOT NULL DEFAULT 0,
  lease_ate timestamptz,
  heartbeat_em timestamptz,
  proximo_retry_em timestamptz NOT NULL DEFAULT now(),
  erro text,
  pipeline_versao text NOT NULL,
  request_id text,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jobs_fila ON jobs_ingestao (status, proximo_retry_em);

CREATE TABLE chunks (
  id uuid PRIMARY KEY,
  material_id uuid NOT NULL REFERENCES materiais(id) ON DELETE CASCADE,
  turma_id uuid NOT NULL,
  topico_id uuid NOT NULL,
  ordinal integer NOT NULL,
  conteudo text NOT NULL,
  token_count integer NOT NULL,
  pagina_inicio integer NOT NULL CHECK (pagina_inicio >= 1),
  pagina_fim integer NOT NULL CHECK (pagina_fim >= pagina_inicio),
  ancoras jsonb NOT NULL,
  embedding vector NOT NULL,
  embedding_modelo text NOT NULL,
  embedding_dim integer NOT NULL,
  chunker_versao text NOT NULL,
  UNIQUE (material_id, ordinal)
);
CREATE INDEX chunks_escopo ON chunks (turma_id, topico_id, embedding_modelo);

CREATE TABLE conceitos (
  id uuid PRIMARY KEY,
  turma_id uuid NOT NULL REFERENCES turmas(id) ON DELETE CASCADE,
  nome text NOT NULL,
  nome_normalizado text NOT NULL,
  unificado_em uuid REFERENCES conceitos(id),
  revisado boolean NOT NULL DEFAULT false,
  criado_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (turma_id, nome_normalizado)
);

CREATE TABLE conceito_material (
  conceito_id uuid NOT NULL REFERENCES conceitos(id) ON DELETE CASCADE,
  material_id uuid NOT NULL REFERENCES materiais(id) ON DELETE CASCADE,
  PRIMARY KEY (conceito_id, material_id)
);

CREATE TABLE conceito_chunk (
  conceito_id uuid NOT NULL REFERENCES conceitos(id) ON DELETE CASCADE,
  chunk_id uuid NOT NULL REFERENCES chunks(id) ON DELETE CASCADE,
  PRIMARY KEY (conceito_id, chunk_id)
);

CREATE TABLE sessoes (
  id uuid PRIMARY KEY,
  aluno_id uuid NOT NULL REFERENCES usuarios(id),
  turma_id uuid NOT NULL,
  topico_id uuid NOT NULL,
  politica_versao_id uuid NOT NULL,
  nivel_pista integer NOT NULL DEFAULT 0 CHECK (nivel_pista BETWEEN 0 AND 4),
  nivel_max integer NOT NULL DEFAULT 0 CHECK (nivel_max BETWEEN 0 AND 4),
  tentativas_incorretas integer NOT NULL DEFAULT 0 CHECK (tentativas_incorretas >= 0),
  estado text NOT NULL DEFAULT 'aberta'
    CHECK (estado IN ('aberta', 'aguardando_confirmacao', 'resolvida', 'encerrada_sem_resolucao')),
  pergunta_inicial text,
  simulado boolean NOT NULL DEFAULT false,
  lock_version integer NOT NULL DEFAULT 0,
  criada_em timestamptz NOT NULL DEFAULT now(),
  atualizada_em timestamptz NOT NULL DEFAULT now(),
  encerrada_em timestamptz,
  FOREIGN KEY (topico_id, turma_id) REFERENCES topicos(id, turma_id),
  FOREIGN KEY (politica_versao_id, turma_id) REFERENCES politica_versoes(id, turma_id),
  FOREIGN KEY (turma_id, aluno_id) REFERENCES matriculas(turma_id, aluno_id)
);
CREATE INDEX sessoes_aluno ON sessoes (aluno_id, criada_em DESC);
CREATE INDEX sessoes_turma ON sessoes (turma_id, topico_id, criada_em);

CREATE TABLE turnos (
  id uuid PRIMARY KEY,
  sessao_id uuid NOT NULL REFERENCES sessoes(id) ON DELETE CASCADE,
  idempotency_key text NOT NULL,
  payload_hash text NOT NULL,
  status text NOT NULL CHECK (status IN ('aceito', 'processando', 'concluido', 'falho')),
  tipo_resposta text CHECK (tipo_resposta IN ('pedagogica', 'abstencao', 'operacional', 'fallback')),
  motivo text,
  request_id text,
  execucao integer NOT NULL DEFAULT 0,
  nivel_aplicado integer,
  versoes jsonb,
  retrieval jsonb,
  erro text,
  iniciado_em timestamptz NOT NULL DEFAULT now(),
  concluido_em timestamptz,
  UNIQUE (sessao_id, idempotency_key)
);
-- Serializa turnos da mesma sessão (RNF-06): no máximo um em andamento.
CREATE UNIQUE INDEX turnos_um_em_andamento ON turnos (sessao_id)
  WHERE status IN ('aceito', 'processando');

CREATE TABLE mensagens (
  id uuid PRIMARY KEY,
  sessao_id uuid NOT NULL REFERENCES sessoes(id) ON DELETE CASCADE,
  turno_id uuid REFERENCES turnos(id) ON DELETE CASCADE,
  autor text NOT NULL CHECK (autor IN ('aluno', 'tutor')),
  conteudo text NOT NULL,
  pergunta text,
  nivel integer,
  tipo text NOT NULL DEFAULT 'pedagogica',
  posicao integer NOT NULL,
  criada_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (sessao_id, posicao)
);

CREATE TABLE citacoes (
  id uuid PRIMARY KEY,
  mensagem_id uuid NOT NULL REFERENCES mensagens(id) ON DELETE CASCADE,
  chunk_id uuid NOT NULL REFERENCES chunks(id),
  material_id uuid NOT NULL REFERENCES materiais(id),
  material_versao integer NOT NULL,
  pagina integer NOT NULL CHECK (pagina >= 1),
  trecho text NOT NULL,
  ref text NOT NULL,
  ordem integer NOT NULL
);
CREATE INDEX citacoes_mensagem ON citacoes (mensagem_id);

CREATE TABLE analises (
  id uuid PRIMARY KEY,
  turno_id uuid REFERENCES turnos(id) ON DELETE CASCADE,
  mensagem_id uuid NOT NULL REFERENCES mensagens(id) ON DELETE CASCADE,
  sessao_id uuid NOT NULL REFERENCES sessoes(id) ON DELETE CASCADE,
  turma_id uuid NOT NULL,
  topico_id uuid NOT NULL,
  aluno_id uuid NOT NULL,
  conceito_id uuid REFERENCES conceitos(id),
  categoria text NOT NULL,
  entendeu boolean,
  tipo_erro text,
  pediu_resposta boolean NOT NULL DEFAULT false,
  estado text NOT NULL DEFAULT 'ativa' CHECK (estado IN ('ativa', 'substituida')),
  schema_version text NOT NULL,
  versao_modelo text NOT NULL,
  simulado boolean NOT NULL DEFAULT false,
  criada_em timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX analises_uma_ativa ON analises (mensagem_id) WHERE estado = 'ativa';
CREATE INDEX analises_relatorio ON analises (turma_id, topico_id, criada_em);

CREATE TABLE eventos (
  id uuid PRIMARY KEY,
  turno_id uuid NOT NULL REFERENCES turnos(id) ON DELETE CASCADE,
  tipo text NOT NULL,
  dados jsonb,
  criado_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (turno_id, tipo)
);

CREATE TABLE auditoria (
  id uuid PRIMARY KEY,
  ator_id uuid,
  acao text NOT NULL,
  recurso text NOT NULL,
  recurso_id text,
  request_id text,
  resultado text NOT NULL,
  detalhes jsonb,
  criado_em timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE uso_ia (
  id uuid PRIMARY KEY,
  turma_id uuid,
  turno_id uuid,
  job_id uuid,
  tipo text NOT NULL,
  modelo text NOT NULL,
  estado text NOT NULL CHECK (estado IN ('reservado', 'confirmado', 'cancelado')),
  tokens_reservados integer NOT NULL DEFAULT 0,
  tokens_entrada integer NOT NULL DEFAULT 0,
  tokens_saida integer NOT NULL DEFAULT 0,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX uso_ia_turma ON uso_ia (turma_id, criado_em);
