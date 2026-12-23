# Fidelidade da colagem RDS Implementation Plan

> **Para agentes:** use superpowers:subagent-driven-development ou superpowers:executing-plans. Não use testes unitários.

**Goal:** corrigir a fidelidade da colagem RDS no TinyMCE e na prévia PDF sem juntada.

**Architecture:** corrigir primeiro o pipeline Angular de clipboard/RTF/imagens/tabelas; depois alinhar normalização e fontes do backend; por fim reforçar o CT-06 e executar regressão visual.

**Tech Stack:** Angular 12, TinyMCE 6, TypeScript, Java/Spring, Jsoup, Flying Saucer, Playwright e PDF.js.

**Spec:** matriz visual em `playwright/output/inspecao-rds-20261222135726/matriz-visual-rds.html`.

## Global Constraints

- Trabalhar nas branches atuais; não usar worktree.
- Comunicação e implementação em pt-BR.
- Não implementar ou executar testes unitários.
- Usar testes de integração no diretório `playwright`.
- Usar `ALLOW_GENERATE=false`; não juntar documentos.
- Vídeos e capturas sem ocultação.
- Preservar alterações preexistentes.
- Não fazer commit, push, deploy ou publicação externa sem instrução adicional.
- Tabelas podem exceder o A4 sem ajuste ou aviso automático; ajuste manual continua disponível.
- Imagens isoladas devem caber proporcionalmente na área útil.
- Fontes Aptos, Aptos Narrow e Courier New devem ser preservadas no editor e no PDF.
- A imagem do cabeçalho Word deve ser inserida uma vez no início do corpo.

## Review Focus

- Mesclagem vertical RTF deve produzir `rowspan`, sem perder células combinadas.
- Imagem isolada de 1200x750 deve ficar inteira na área útil e no PDF.
- Imagem de cabeçalho RTF não pode ser descartada nem duplicada.
- Tabela Excel 44x19 deve manter a grade mesmo excedendo a página.
- NUL do clipboard Windows deve ser tratado como terminador lógico, sem ocultar bytes brutos.

---

### Task 1: Diagnóstico e referência CT-06

**Files:** `playwright/run-scenarios.cjs`, `playwright/evidence.cjs`, criar `playwright/ct06-visual.cjs` e `playwright/ct06-reference.cjs`.

- [ ] Capturar argumentos completos dos logs TinyMCE, formatos recebidos, evento paste, HTML preparado, HTML final, geometria, capturas, vídeo e SHA-256 do original.
- [ ] Gerar comparação estrutural/visual e classificar produto, RDS, automação e gate.
- [ ] Validar que o diagnóstico identifica imagem cortada, mesclagem vertical, fonte substituída e linhas em branco.

### Task 2: Dimensionamento de imagens

**Files:** `judiciaria-web/src/app/shared/components/template-editor/components/clipboard/editor-images.ts`, `editor-clipboard.ts`, `template-editor.component.ts`.

- [ ] Implementar `calcularDimensoesImagem(larguraOriginal, alturaOriginal, larguraDisponivel, alturaDisponivel)`.
- [ ] Aplicar escala máxima 1 e proporção original a imagens isoladas e seletor de arquivo.
- [ ] Usar a largura útil A4 e respeitar células.
- [ ] Não modificar o binário nem ampliar imagens menores.
- [ ] O CT-06 deve verificar que JPG/PNG não ultrapassam a área útil.

### Task 3: Mesclagem vertical RTF

**Files:** `rtf-clipboard.ts`, criar `rtf-table-grid.ts`, `playwright/rtf-profile.cjs`.

- [ ] Converter `clvmgf/clvmrg` em `rowspan`, preservando `colspan`, estilos, bordas e células combinadas.
- [ ] Emitir somente a célula de origem; rejeitar continuação com conteúdo inconsistente.
- [ ] Preservar a grade no modo de âncoras de imagem.
- [ ] Validar rds_ct06_documento_formatado, DER e tabela mesclada.

### Task 4: Imagem do cabeçalho Word

**Files:** `rtf-clipboard.ts`, `editor-clipboard.ts`, `clipboard-image-anchors.ts`, `editor-images.ts`.

- [ ] Ler imagens em header/headerr/headerl/headerf, ignorando textos e campos de cabeçalho.
- [ ] Deduplicar por hash e inserir cada imagem distinta uma vez no início do corpo.
- [ ] Não duplicar imagem já ancorada no HTML; não alterar imagens do corpo.
- [ ] Validar AMOSTRA e DER.

### Task 5: Largura de tabelas

**Files:** `table-layout.ts`, `table-commands.ts`, `template-editor.component.ts`, `a4-pagination.ts`.

- [ ] Preservar largura declarada/original na colagem.
- [ ] Remover ajuste e aviso automáticos; manter comandos manuais de autoajuste.
- [ ] Permitir overflow horizontal no editor e no PDF, mantendo a largura no payload.
- [ ] Não bloquear prévia por largura excedente; manter proteção de conteúdo/datas somente sem redimensionar a tabela.

### Task 6: Fontes no editor e PDF

**Files:** editor `table-clipboard.ts`, `template-editor.component.ts`, `editor-clipboard.ts`; `judiciaria-service-core/ConteudoDocumentoNormalizer.java`; checkout oficial `documento-service-core`; dependências `judiciaria-service`.

- [ ] Adicionar Aptos, Aptos Narrow e Courier New à lista suportada.
- [ ] Incorporar as famílias/variantes autorizadas ao documento-service-core e registrar no Flying Saucer.
- [ ] Atualizar dependências do core e serviço.
- [ ] Substituir por Arial somente fonte realmente indisponível.
- [ ] Validar as cinco fontes nos documentos RDS.

### Task 7: Texto simples

**Files:** `editor-clipboard.ts`.

- [ ] Preservar CRLF/CR normalizados, linhas vazias consecutivas, tabs e caracteres especiais.
- [ ] Representar linha vazia como bloco editável com `<br>`.
- [ ] Manter Ctrl+Shift+V e uma única operação de undo.
- [ ] Validar TXT e JSON sintético.

### Task 8: Paginação/bordas

**Files:** `a4-pagination.ts`, `table-layout.ts`, `rtf-clipboard.ts`, `judiciaria-service-core/ConteudoDocumentoNormalizer.java`.

- [ ] Manter cabeçalho da tabela com a primeira linha de dados quando houver espaço insuficiente.
- [ ] Preservar bordas visíveis e não inventar bordas em tabelas sem bordas.
- [ ] Não enviar elementos auxiliares de paginação ao backend.
- [ ] Validar HTML, AMOSTRA e DER.

### Task 9: CT-06 e regressão

**Files:** `rds-clipboard-observer.cjs`, `application.cjs`, `rtf-profile.cjs`, `pdf-audit.cjs`, `run-scenarios.cjs`.

- [ ] Separar bytes brutos do texto lógico terminado por NUL.
- [ ] Exigir resposta RDS nova, estável e compatível com o nome solicitado.
- [ ] Tornar a grade RTF independente de quantidade fixa de células.
- [ ] Auditar limites de imagens no PDF; resolver Poppler pelo PATH.
- [ ] Diferenciar RDS, produto, automação e gate; aumentar espera de prévia de documento grande a 120s.
- [ ] Rodar CT-01..CT-05, CT-06 para os 15 arquivos e CT06_EDIT_ROMAN=true no ARESP.
- [ ] Gerar matriz final HTML com original, formatos, console, editor, PDF, diferenças, status e evidências.

## Acceptance

- [ ] Imagens JPG/PNG completas no editor e PDF.
- [ ] Mesclagens verticais/horizontais preservadas.
- [ ] Cabeçalho Word inserido uma vez.
- [ ] Tabelas largas mantêm largura e não são ajustadas automaticamente.
- [ ] Fontes solicitadas preservadas no editor/PDF.
- [ ] Linhas vazias preservadas.
- [ ] ARESP mantém 36 itens romanos editáveis e undo/redo.
- [ ] Todos os 15 arquivos têm artefatos visuais sem ocultação.

