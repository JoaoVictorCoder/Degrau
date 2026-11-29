-- Atividades: exercícios que o professor publica numa turma, ligados a um
-- tópico (e, portanto, ao material daquele tópico). O aluno resolve cada
-- atividade numa sessão do tutor; o enunciado vira o contexto da sessão.
CREATE TABLE atividades (
  id uuid PRIMARY KEY,
  turma_id uuid NOT NULL REFERENCES turmas(id) ON DELETE CASCADE,
  topico_id uuid NOT NULL,
  titulo text NOT NULL CHECK (length(titulo) BETWEEN 1 AND 120),
  enunciado text NOT NULL CHECK (length(enunciado) BETWEEN 1 AND 4000),
  prazo date,
  status text NOT NULL DEFAULT 'publicada' CHECK (status IN ('publicada', 'encerrada')),
  demo boolean NOT NULL DEFAULT false,
  criada_por uuid REFERENCES usuarios(id),
  criada_em timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (topico_id, turma_id) REFERENCES topicos(id, turma_id),
  UNIQUE (id, turma_id)
);
CREATE INDEX atividades_turma ON atividades (turma_id, criada_em);

ALTER TABLE sessoes ADD COLUMN atividade_id uuid;
ALTER TABLE sessoes ADD CONSTRAINT sessoes_atividade_fk
  FOREIGN KEY (atividade_id, turma_id) REFERENCES atividades(id, turma_id);
CREATE INDEX sessoes_atividade ON sessoes (atividade_id, aluno_id) WHERE atividade_id IS NOT NULL;
