# Execução da automação real

## Atualização da execução — 28/11/2026

As execuções mais recentes foram feitas no componente real, pelo Chromium já
aberto via CDP, sem componente auxiliar, HTML inventado ou teste unitário.

| Cenário | Execução | Resultado | Evidência principal |
|---|---|---|---|
| CT-01 Excel direto | `output/2026-11-28T19-56-12-401Z/ct-01` | **Reprovado** | A cópia nativa do Excel, a grade 44×19, seleção de coluna/linha/2×2, divisão real, undo/redo e o PDF foram comprovados. A prévia após a divisão bloqueou com `A tabela 1 contém conteúdo fora da área útil`. O autoajuste permitiu gerar a prévia e a peça. |
| CT-02 Word desktop direto | `output/2026-11-28T20-01-31-778Z/ct-02` | **Inconclusivo** | DOCX local copiado pelo Word, 40 verificações sem falhas, prévia A4 de 10 páginas, geração HTTP 200 e peça correlacionada pelo ID real `183`, folhas 1612–1621. As páginas da prévia e da peça foram inspecionadas visualmente; falta o vídeo da janela nativa no mesmo fluxo. |
| CT-03 MySharePoint direto | `output/2026-11-28T20-08-52-383Z/ct-03` | **Bloqueado** | A sessão foi recarregada e a superfície real do Word Online foi encontrada. A cópia produziu apenas 76 caracteres, a sequência do clipboard não mudou e a seleção integral de 5.513 caracteres não foi comprovada; o runner recusou colar conteúdo parcial. |
| CT-04 Bloco de Notas → Excel | `output/2026-11-28T19-30-02-822Z/ct-04` | **Bloqueado** | A cópia do Bloco de Notas retornou 101 caracteres incompatíveis com os cinco parágrafos esperados; não houve colagem substituta. |
| CT-05 Bloco de Notas → Excel → MySharePoint | `output/2026-11-28T19-30-37-844Z/ct-05` | **Bloqueado** | O mesmo bloqueio verificável do Bloco de Notas impediu avançar para as demais origens. |

O fluxo de PDF juntado foi endurecido em `application.cjs`: o runner agora
localiza a linha pelo rótulo exclusivo, extrai o ID da peça e o intervalo de
folhas, captura a resposta `/peca/{id}/` ou, quando o visualizador usa cache,
extrai o `PDFViewerApplication.pdfDocument` exibido. A evidência JSON registra
`pieceId`, `pageRange`, URL e origem da captura. Isso corrigiu a falsa associação
anterior em que o rótulo da CT-01 apontava para o PDF de uma execução CT-02.

A inspeção visual da peça CT-01 (`joined/pdf-page-1.png` a
`joined/pdf-page-4.png`) confirma a tabela Excel nas folhas 1608–1611. A peça
CT-02 (`joined/pdf-page-01.png` a `joined/pdf-page-10.png`) contém o documento
Word nas folhas 1612–1621, com imagens, bordas e tabelas legíveis. As auditorias
textuais não detectaram datas fragmentadas ou conteúdo fora da página nesses
PDFs, mas permanecem auxiliares e não substituem a inspeção visual.

O vídeo contínuo de cada CT grava a aba real do editor sem mascarar textos. A
captura simultânea das janelas nativas do Excel, Word e Bloco de Notas continua
pendente porque a captura desktop do Windows permanece indisponível nesta
sessão; por isso nenhum cenário é promovido artificialmente a `Aprovado`.

Processo: `202304017207`  
Aplicação: `http://localhost:4200/processo/59520/202304017207`  
Chromium: aba existente via CDP `127.0.0.1:9222`  
Data da execução: 28/11/2026

## Resultado observado

| Cenário | Resultado | Evidência principal | Motivo / pendência |
|---|---|---|---|
| CT-01 Excel direto | Reprovado | [`03-04-06-792Z/ct-01`](output/2026-11-28T03-04-06-792Z/ct-01) | A tabela real A1:S44 (44×19) passou pela colagem, seleção, divisão e undo/redo. A prévia bloqueou a tabela por conteúdo fora da área útil; o autoajuste foi tentado e a geração retornou HTTP 200. O PDF juntado não foi correlacionado nessa execução. |
| CT-02 Word desktop direto | Inconclusivo | [`03-22-28-152Z/ct-02`](output/2026-11-28T03-22-28-152Z/ct-02) | DOCX real local foi aberto pelo Word e copiado com HTML nativo; 6 tabelas, seleção, divisão, undo/redo, prévia A4 e geração passaram. A peça foi encontrada pelo complemento exclusivo e o PDF juntado foi salvo/auditado em `joined/joined.pdf`; falta inspeção visual humana final. |
| CT-03 MySharePoint direto | Bloqueado | [`03-24-47-682Z/ct-03`](output/2026-11-28T03-24-47-682Z/ct-03) | O Word Online real informou `A sessão Expirou`; a automação recusou copiar clipboard potencialmente antigo ou parcial. |
| CT-04 Bloco de Notas → Excel | Bloqueado | [`03-24-47-682Z/ct-04`](output/2026-11-28T03-24-47-682Z/ct-04) | O texto copiado pelo Bloco de Notas não coincidiu com a entrada esperada; o cenário não colou conteúdo falso nem avançou. |
| CT-05 Bloco de Notas → Excel → MySharePoint | Bloqueado | [`03-24-47-682Z/ct-05`](output/2026-11-28T03-24-47-682Z/ct-05) | Mesmo bloqueio verificável do Bloco de Notas; a sequência não foi mascarada como aprovada. |

## Evidências

Cada cenário gera `resultado.json`, payload da prévia, HTML consolidado,
seleções, PNGs e vídeo `video-editor-continuo-sem-mascara.mp4` com frames reais
do editor. O vídeo usa o screencast do Chromium sem mascarar os textos.

O capturador nativo do Excel registra `HTML Format`, `UnicodeText` e `Csv` por
Win32. A execução do Excel comprovou o workbook correto, planilha `Planilha1`,
intervalo `A1:S44`, 44 linhas e 19 colunas. O Word registra o DOCX real e seus
formatos de clipboard. O Bloco de Notas e o Word Online permanecem bloqueados
quando a origem não pode ser comprovada.

O auditor [`pdf-audit.cjs`](pdf-audit.cjs) verifica assinatura, páginas A4,
coordenadas de texto, fontes/tamanhos, datas candidatas fragmentadas,
overflow e rasteriza todas as páginas. Ele deixa explícito que a inspeção
visual humana ainda é obrigatória.

## Verificações executadas

- `node --check` passou para os seis módulos JavaScript da automação.
- Não foram criados nem executados testes unitários.
- Não houve alteração no produto Angular nem no backend nesta execução.
- Não houve worktree, troca de branch, commit, push ou deploy.
- A sessão local foi comprovada com `auth.inspect` e GET autenticado HTTP 200.

## Limites para aceite final

Os cenários não devem ser chamados de aprovados enquanto não houver captura
contínua das origens desktop no mesmo vídeo e inspeção visual do PDF retornado
pela prévia e do PDF efetivamente juntado. CT-01 registra um defeito real de
área útil/autoajuste; CT-03–CT-05 dependem de desbloquear as origens nativas.
