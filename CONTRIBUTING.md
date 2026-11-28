# Como contribuir

Este guia explica como trabalhamos com Git e GitHub no projeto CallSecBR.

## Branches

| Branch | Para que serve |
| --- | --- |
| `main` | Versão estável. Só recebe código vindo da `dev`. |
| `dev` | Branch de desenvolvimento e branch padrão do repositório. Todo trabalho novo parte dela. |

As duas branches são protegidas:

- Ninguém faz push direto nelas. Toda alteração entra por pull request (PR).
- Todo PR precisa de **1 aprovação** de outra pessoa antes do merge.
- Se você enviar um commit novo depois de aprovado, a aprovação cai e o PR precisa ser revisado de novo.
- Force push e exclusão dessas branches estão bloqueados.

## Fluxo de trabalho

### 1. Atualize a `dev`

```bash
git checkout dev
git pull
```

### 2. Crie uma branch para a sua tarefa

Sempre a partir da `dev`, com um nome que diga o que você está fazendo:

```bash
git checkout -b feature/nome-da-tarefa
```

Prefixos que usamos:

| Prefixo | Quando usar | Exemplo |
| --- | --- | --- |
| `feature/` | Funcionalidade nova | `feature/tela-de-login` |
| `fix/` | Correção de bug | `fix/erro-ao-salvar` |
| `docs/` | Só documentação | `docs/readme` |
| `chore/` | Configuração, dependências, ajustes internos | `chore/atualiza-dependencias` |

### 3. Faça commits pequenos e claros

```bash
git add <arquivos>
git commit -m "Adiciona validação de e-mail no cadastro"
```

Escreva a mensagem no imperativo e diga **o que** a mudança faz ("Adiciona…", "Corrige…", "Remove…").

### 4. Envie a branch

```bash
git push -u origin feature/nome-da-tarefa
```

### 5. Abra o pull request para a `dev`

Pelo link que aparece no terminal depois do push, pelo site do GitHub, pelo GitHub Desktop ou pela CLI:

```bash
gh pr create --base dev
```

Na descrição do PR, conte o que mudou, por que mudou e como testar.

### 6. Revisão e merge

- Peça para alguém do time revisar.
- Se pedirem ajustes, faça novos commits na mesma branch e envie de novo. O PR se atualiza sozinho.
- Depois de aprovado, faça o merge e apague a branch da tarefa.

## Levando a `dev` para a `main`

Quando a `dev` estiver estável e pronta para virar versão:

1. Abra um PR com **base `main`** e **compare `dev`**.
2. Revise e aprove como qualquer outro PR.
3. Faça o merge.

```bash
gh pr create --base main --head dev --title "Release: <resumo>"
```

## Dicas

- **Sua branch ficou desatualizada?** Traga as novidades da `dev` para ela:
  ```bash
  git checkout dev
  git pull
  git checkout feature/nome-da-tarefa
  git merge dev
  ```
- **Deu conflito?** Resolva os arquivos marcados, depois rode `git add` e `git commit`. Se travar, peça ajuda no grupo antes de forçar qualquer coisa.
- **Não tem acesso de escrita?** Peça a um admin para adicionar você em *Settings → Collaborators*.
