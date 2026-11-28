// Validação e extração de PDF textual (RF-11, RNF-04). Sem OCR no MVP (DEC-05).
import { extractText, getDocumentProxy } from "unpdf";
import { ErroApi } from "../lib/util.ts";

export interface Pagina {
  pagina: number; // base 1
  texto: string;
}

export class ErroPdf extends ErroApi {
  constructor(codigo: string, mensagem: string, status = 422) {
    super(status, codigo, mensagem);
  }
}

export function assinaturaPdf(buf: Buffer): boolean {
  return buf.length > 5 && buf.subarray(0, 5).toString("latin1") === "%PDF-";
}

export async function extrairPaginas(buf: Buffer, limites: { maxPaginas: number }): Promise<Pagina[]> {
  if (!assinaturaPdf(buf)) {
    throw new ErroPdf("pdf_invalido", "O arquivo não é um PDF válido. Exporte o material como PDF e tente de novo.", 415);
  }
  let doc;
  try {
    doc = await getDocumentProxy(new Uint8Array(buf));
  } catch (e) {
    const nome = (e as { name?: string }).name ?? "";
    if (nome === "PasswordException") {
      throw new ErroPdf("pdf_protegido", "O PDF está protegido por senha. Envie uma versão sem senha.");
    }
    throw new ErroPdf("pdf_corrompido", "Não foi possível ler o PDF. Verifique se o arquivo abre normalmente.");
  }
  try {
    if (doc.numPages > limites.maxPaginas) {
      throw new ErroPdf(
        "pdf_muitas_paginas",
        `O PDF tem ${doc.numPages} páginas; o limite é ${limites.maxPaginas}. Divida o material em partes.`,
        413,
      );
    }
    const { text } = await extractText(doc, { mergePages: false });
    const paginas = (text as string[]).map((t, i) => ({
      pagina: i + 1,
      texto: t.replace(/\u0000/g, "").replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").trim(),
    }));
    const util = paginas.reduce((s, p) => s + p.texto.replace(/\s/g, "").length, 0);
    if (util < Math.max(200, paginas.length * 20)) {
      throw new ErroPdf(
        "pdf_sem_texto",
        "O PDF não tem texto selecionável (parece digitalizado). Envie um PDF com texto; OCR ainda não é suportado.",
      );
    }
    return paginas;
  } finally {
    await (doc as unknown as { destroy?: () => Promise<void> }).destroy?.().catch(() => {});
  }
}
