-- Arquivos dos materiais guardados no banco (bytea), fora de qualquer raiz
-- pública. Assim sobrevivem a reinícios em hospedagem com disco efêmero e
-- entram no mesmo backup/restauração do restante dos dados (RNF-04, RNF-08).
CREATE TABLE arquivos_materiais (
  storage_key text PRIMARY KEY,
  conteudo bytea NOT NULL,
  tamanho integer NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now()
);
