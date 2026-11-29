import { useEffect, useState } from "react";
import { Aviso, Carregando, Modal } from "../ui.tsx";
import type { Citacao } from "../api.ts";

/** Leitor de material: abre o PDF autorizado na página citada (RF-20). */
export function LeitorMaterial({ citacao, aoFechar }: { citacao: Citacao | null; aoFechar: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    if (!citacao) return;
    let objeto: string | null = null;
    setUrl(null);
    setErro(null);
    fetch(`/api/v1/materiais/${citacao.material_id}/arquivo`, { credentials: "same-origin" })
      .then(async (r) => {
        if (r.status === 410) throw new Error("Este material foi retirado pelo professor. A citação fica registrada no histórico.");
        if (r.status === 401) throw new Error("Sua sessão expirou. Entre novamente.");
        if (!r.ok) throw new Error("Não foi possível abrir o material agora.");
        objeto = URL.createObjectURL(await r.blob());
        setUrl(objeto);
      })
      .catch((e: Error) => setErro(e.message));
    return () => {
      if (objeto) URL.revokeObjectURL(objeto);
    };
  }, [citacao]);

  return (
    <Modal titulo={citacao ? `${citacao.titulo} · página ${citacao.pagina}` : ""} aberto={!!citacao} aoFechar={aoFechar} largo>
      {citacao && (
        <div className="flex flex-col gap-3">
          <blockquote className="rounded-lg bg-citacao px-4 py-3 text-[15px] leading-relaxed">
            “{citacao.trecho}”
            <footer className="mt-1.5 text-[13px] font-semibold text-citacao-fonte">
              {citacao.titulo} · versão {citacao.versao} · p. {citacao.pagina}
            </footer>
          </blockquote>
          {erro && <Aviso tipo="erro">{erro}</Aviso>}
          {!erro && !url && <Carregando texto="Abrindo o material…" />}
          {url && (
            <iframe
              title={`${citacao.titulo}, página ${citacao.pagina}`}
              src={`${url}#page=${citacao.pagina}`}
              className="h-[68vh] w-full rounded-lg border border-borda"
            />
          )}
        </div>
      )}
    </Modal>
  );
}
