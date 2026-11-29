import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { Navigate, Route, Routes, useNavigate } from "react-router-dom";
import { api, type Usuario } from "./api.ts";
import { Carregando } from "./ui.tsx";
import { Entrada } from "./paginas/Entrada.tsx";
import { AreaAluno } from "./paginas/AreaAluno.tsx";
import { AreaProfessor } from "./paginas/AreaProfessor.tsx";

interface Auth {
  usuario: Usuario | null;
  definir: (u: Usuario | null) => void;
  sair: () => Promise<void>;
}
const AuthCtx = createContext<Auth>(null!);
export const useAuth = () => useContext(AuthCtx);

export function App() {
  const [usuario, setUsuario] = useState<Usuario | null>(null);
  const [pronto, setPronto] = useState(false);
  const navegar = useNavigate();

  useEffect(() => {
    api<{ usuario: Usuario }>("/auth/me")
      .then((r) => setUsuario(r.usuario))
      .catch(() => setUsuario(null))
      .finally(() => setPronto(true));
  }, []);

  const sair = useCallback(async () => {
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    setUsuario(null);
    navegar("/");
  }, [navegar]);

  if (!pronto) return <Carregando />;
  const casa = usuario ? (usuario.papel === "professor" ? "/professor" : "/aluno") : "/";

  return (
    <AuthCtx.Provider value={{ usuario, definir: setUsuario, sair }}>
      <Routes>
        <Route path="/" element={usuario ? <Navigate to={casa} replace /> : <Entrada />} />
        <Route path="/aluno/*" element={usuario?.papel === "aluno" ? <AreaAluno /> : <Navigate to={casa} replace />} />
        <Route path="/professor/*" element={usuario?.papel === "professor" ? <AreaProfessor /> : <Navigate to={casa} replace />} />
        <Route path="*" element={<Navigate to={casa} replace />} />
      </Routes>
    </AuthCtx.Provider>
  );
}
