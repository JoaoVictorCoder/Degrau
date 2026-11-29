// Validação determinística da resposta candidata ANTES de qualquer byte chegar
// ao navegador (RF-29, RI-03, RI-12). A checagem de vazamento por LLM é uma
// camada adicional executada pelo motor; nenhuma camada sozinha é suficiente.
import type { Candidata, Trecho } from "../ai/tipos.ts";

export interface CitacaoValidada {
  ref: string;
  chunkId: string;
  materialId: string;
  materialVersao: number;
  titulo: string;
  pagina: number;
  trecho: string;
  ordem: number;
}

export interface ResultadoValidacao {
  ok: boolean;
  motivos: string[];
  citacoes: CitacaoValidada[];
}

/**
 * A pergunta orientadora é exibida à parte (pergunta_final). Alguns modelos a
 * repetem no fim do texto; remove essas perguntas finais para não mostrar duas
 * perguntas (as citações continuam na lista de referências). Nunca deixa o
 * texto vazio.
 */
export function limparTexto(texto: string): string {
  return semPerguntaNoFim(separarMarcadores(texto));
}

/** "[C2, C4]" vira "[C2][C4]": a interface só transforma marcadores simples em chips. */
export function separarMarcadores(texto: string): string {
  return texto.replace(/\[(C\d+(?:\s*[,;]\s*C\d+)+)\]/g, (_, g: string) =>
    g.split(/\s*[,;]\s*/).map((r) => `[${r}]`).join(""),
  );
}

export function semPerguntaNoFim(texto: string): string {
  let t = texto.trim();
  for (;;) {
    const m = t.match(/(^|[.!?…:]\s+)([^.!?…]*\?)\s*$/);
    if (!m) break;
    const resto = t.slice(0, m.index! + m[1]!.length).trim();
    if (!resto) break;
    t = resto;
  }
  return t;
}

function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[“”«»"]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

/** Página física (base 1) onde começa um deslocamento dentro do chunk. */
export function paginaDoDeslocamento(t: Pick<Trecho, "ancoras" | "paginaInicio">, deslocamento: number): number {
  let pagina = t.paginaInicio;
  for (const a of [...t.ancoras].sort((x, y) => x.inicio - y.inicio)) {
    if (a.inicio <= deslocamento) pagina = a.pagina;
  }
  return pagina;
}

/** Localiza a citação literal no chunk tolerando diferenças de espaço/aspas. */
function localizar(trecho: string, conteudo: string): number {
  const alvo = norm(trecho).replace(/^\.\.\.|\.\.\.$/g, "").trim();
  if (alvo.length < 12) return -1;
  const fonte = norm(conteudo);
  const idx = fonte.indexOf(alvo);
  if (idx < 0) return -1;
  // Mapeia o índice normalizado de volta ao original (aproximação proporcional
  // suficiente para escolher a página via âncoras).
  return Math.floor((idx / Math.max(1, fonte.length)) * conteudo.length);
}

export function validarCandidata(c: Candidata, trechos: Trecho[], nivel: number): ResultadoValidacao {
  const motivos: string[] = [];
  const porRef = new Map(trechos.map((t) => [t.ref, t]));
  const texto = c.texto.trim();
  const pergunta = c.pergunta_final.trim();

  if (!texto) motivos.push("texto vazio");
  const limite = nivel === 4 ? 2400 : 1400;
  if (texto.length > limite) motivos.push(`texto acima de ${limite} caracteres`);
  if (!pergunta.endsWith("?")) motivos.push("a fala deve terminar com uma pergunta orientadora (RN-10)");
  if (pergunta.length > 400) motivos.push("pergunta final longa demais");
  if (/<\s*\/?\s*[a-z]/i.test(texto + pergunta) || /https?:\/\//i.test(texto + pergunta)) {
    motivos.push("HTML ou links não são permitidos");
  }

  // Marcadores [Cn] no texto precisam existir entre os trechos recuperados neste turno.
  // Aceita marcadores agrupados ("[C2, C4]"), checando cada referência.
  const marcadores = [...texto.matchAll(/\[(C\d+(?:\s*[,;]\s*C\d+)*)\]/g)].flatMap((m) => m[1]!.split(/\s*[,;]\s*/));
  for (const m of marcadores) {
    if (!porRef.has(m)) motivos.push(`marcador ${m} não corresponde a trecho recuperado (RI-03)`);
  }

  const citacoes: CitacaoValidada[] = [];
  const vistos = new Set<string>();
  c.citacoes.forEach((ci, i) => {
    const t = porRef.get(ci.ref);
    if (!t) {
      motivos.push(`citação ${ci.ref} inexistente neste turno (RI-03)`);
      return;
    }
    const desloc = localizar(ci.trecho, t.conteudo);
    if (desloc < 0) {
      motivos.push(`trecho citado em ${ci.ref} não é literal do material`);
      return;
    }
    if (vistos.has(ci.ref + ci.trecho)) return;
    vistos.add(ci.ref + ci.trecho);
    citacoes.push({
      ref: ci.ref,
      chunkId: t.chunkId,
      materialId: t.materialId,
      materialVersao: t.materialVersao,
      titulo: t.titulo,
      pagina: paginaDoDeslocamento(t, desloc),
      trecho: ci.trecho.trim().slice(0, 300),
      ordem: i,
    });
  });
  for (const m of new Set(marcadores)) {
    if (porRef.has(m) && !citacoes.some((x) => x.ref === m)) {
      motivos.push(`marcador ${m} sem trecho literal correspondente`);
    }
  }

  if (nivel >= 1 && citacoes.length === 0) {
    motivos.push("pistas a partir do nível 1 precisam de ao menos uma citação válida (RF-20)");
  }

  // Aspas no texto precisam ser trechos literais de algum chunk citado.
  for (const m of texto.matchAll(/[“"]([^”"]{12,})[”"]/g)) {
    const q = m[1]!;
    const ok = citacoes.some((ci) => localizar(q, porRef.get(ci.ref)!.conteudo) >= 0);
    if (!ok) motivos.push("texto entre aspas não é literal de um trecho citado");
  }

  // Menções a páginas precisam estar dentro das páginas dos trechos citados.
  const paginasValidas = new Set<number>();
  for (const ci of citacoes) {
    const t = porRef.get(ci.ref)!;
    for (let p = t.paginaInicio; p <= t.paginaFim; p++) paginasValidas.add(p);
  }
  for (const m of (texto + " " + pergunta).matchAll(/\b(?:p\.|pág\.?|página)\s*(\d{1,4})\b/gi)) {
    if (!paginasValidas.has(Number(m[1]))) motivos.push(`página ${m[1]} não pertence aos trechos citados (RI-03)`);
  }

  return { ok: motivos.length === 0, motivos, citacoes };
}

/** Fala segura usada quando a candidata é reprovada duas vezes (RF-29). */
export function falaSegura(nivel: number): { texto: string; pergunta: string } {
  return {
    texto:
      nivel === 0
        ? "Vamos com calma. Antes de seguir, quero entender melhor o seu ponto de partida."
        : "Não consegui montar uma pista segura agora. Vamos dar um passo para trás.",
    pergunta: "Qual parte da sua dúvida você já consegue explicar com as suas palavras?",
  };
}
