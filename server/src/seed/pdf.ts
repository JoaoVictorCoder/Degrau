// Gera PDFs textuais (com camada de texto) a partir do conteúdo original.
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

export async function gerarPdf(titulo: string, paginas: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.setTitle(titulo);
  doc.setProducer("Tutor Socrático - seed de demonstração");
  const fonte = await doc.embedFont(StandardFonts.Helvetica);
  const negrito = await doc.embedFont(StandardFonts.HelveticaBold);
  const L = 595;
  const A = 842;
  const margem = 56;
  const largura = L - margem * 2;

  paginas.forEach((texto, i) => {
    const page = doc.addPage([L, A]);
    let y = A - margem;
    const [primeira, ...resto] = texto.split("\n");
    const linhas = (t: string, f: typeof fonte, tam: number) => {
      const out: string[] = [];
      for (const par of t.split("\n")) {
        let atual = "";
        for (const w of par.split(" ")) {
          const tent = atual ? `${atual} ${w}` : w;
          if (f.widthOfTextAtSize(tent, tam) > largura) {
            out.push(atual);
            atual = w;
          } else atual = tent;
        }
        out.push(atual);
        out.push("");
      }
      return out;
    };
    for (const l of linhas(primeira!, negrito, 15)) {
      page.drawText(l, { x: margem, y, size: 15, font: negrito, color: rgb(0.1, 0.1, 0.1) });
      y -= l ? 20 : 6;
    }
    y -= 6;
    for (const l of linhas(resto.join("\n"), fonte, 11.5)) {
      page.drawText(l, { x: margem, y, size: 11.5, font: fonte, color: rgb(0.15, 0.15, 0.15) });
      y -= l ? 16 : 7;
    }
    page.drawText(`${titulo} · página ${i + 1}`, { x: margem, y: 30, size: 8, font: fonte, color: rgb(0.45, 0.45, 0.45) });
  });
  return Buffer.from(await doc.save());
}
