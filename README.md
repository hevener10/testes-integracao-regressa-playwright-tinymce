# Automação de integração das tabelas do editor Judiciária

O executor usa `playwright-core` por meio do conector local `login-judiciaria-local` e se conecta ao Chromium existente em `127.0.0.1:9222`. Ele trabalha no editor real do processo `202304017207` e não cria componente auxiliar.

```powershell
Set-Location C:\projetos\judiciaria\judiciaria\playwright
node .\run-scenarios.cjs
```

Para executar um subconjunto reproduzível, use `SCENARIOS=CT-01,CT-02` (os
valores aceitos na suíte comum são CT-01 a CT-06; execute o CT-07 separadamente). A suíte conecta-se ao Chromium existente em
`127.0.0.1:9222`, reutiliza a aba real do processo quando ela existe e abre a
URL do processo em uma nova aba do mesmo contexto quando ela está ausente. Ela
nunca cria contexto, perfil ou componente auxiliar. O pré-voo fica em
`output/<run-id>/preflight.json` e identifica a origem do bloqueio sem registrar tokens.
Confira `pageOpenedByRunner` para distinguir abertura de reutilização. Sem navegação,
`frontendStatus` fica nulo. O executor verifica o Angular e exige sessão compatível
e GET autenticado com JSON HTTP 200 antes de abrir o modal ou solicitar a cópia.
Se aparecer `LOCAL_SESSION_NOT_READY` por local divergente, selecione em homologação
o local de atividade configurado em `JUDICIARIA_LOCAL_ATIVIDADE` e execute novamente.
O executor só transfere a sessão de uma aba de homologação validada.

Os artefatos ficam em `output/<run-id>/`. Cada cenário tem seu próprio `resultado.json`, vídeo, capturas, HTML, seleção, payload e PDF da prévia.

**Evidências de desenvolvimento:** grave a interface real sem ocultar campos,
textos, imagens, tabelas ou a prévia. Preserve o conteúdo dos documentos nos
arquivos de diagnóstico. Tamanhos e hashes complementam esses arquivos e não
os substituem. Não introduza mascaramento sem solicitação explícita. A
autenticação é separada e não deve exportar credenciais para o relatório.

Por segurança, `Gerar Documento` não é acionado por padrão, pois junta uma peça ao processo. A automação registra essa etapa como pendente. Só deve ser habilitada em uma execução explicitamente autorizada:

```powershell
$env:ALLOW_GENERATE='true'
node .\run-scenarios.cjs
```

Se a função real de divisão não estiver disponível na interface, o cenário será registrado como `Bloqueado — funcionalidade de divisão não encontrada no componente real`. O executor não inventa botões nem injeta HTML para substituir a cópia nativa.

Nos CT-01 a CT-06, o resultado funcional é `Aprovado` quando as verificações
passam e não há erros ou pendências obrigatórias. O comando retorna código
`0` quando todos os cenários e rodadas selecionados são aprovados. Os CT-01
a CT-05 ainda registram a pendência de geração e juntada quando essa etapa
está desativada. O CT-06 não executa essa etapa.

O vídeo obrigatório registra a aba real do Chromium com `Page.startScreencast`,
sem máscaras. Uma gravação vazia ou com falha de codificação impede a aprovação.
Nos CT-01 a CT-06, o PDF e as capturas são artefatos automáticos, sem uma
etapa de revisão manual bloqueando o resultado.

### CT-07 — finais de linha no Word, TinyMCE e na prévia

Antes de abrir o modal ou usar o clipboard, o executor procura `pdfinfo` e
`pdftoppm` da mesma versão e pasta em `POPPLER_BIN`, no `PATH` e, no Windows,
no runtime instalado (AppX e WindowsApps). Veja `poppler-runtime.json` na
pasta da rodada. `POPPLER_NOT_FOUND` indica bloqueio de ambiente.

O CT-07 exige Word desktop, Python e a revisão do ARESP de **68 blocos**.
A revisão de 63 blocos da pasta RDS-Testes é outra referência, usada no
CT-06. Se a origem padrão não for compatível, a execução para uma só vez,
antes da cópia. Para repetir a execução com a referência preservada nesta
máquina, informe a origem explicitamente (ou indique a cópia equivalente):

```powershell
$env:ALLOW_GENERATE='false'
$env:CT07_SOURCE_FILE=(Resolve-Path '.\output\pamela-local\ct-07\2026-12-23T13-13-32-721Z\ct-07-A\original.docx').Path
try { npm.cmd run test:ct07 }
finally { Remove-Item Env:CT07_SOURCE_FILE }
```

Use `SCENARIOS=CT-07-B` com `npm.cmd run test:scenarios` para executar
somente a mudança para 12 pt. A, C e D exercitam a colagem, a remoção de
pontuação e a redigitação. Nenhum cenário do CT-07 realiza juntada.

Em `output/pamela-local/ct-07/<run-id>/`, confira `source.json` e o
`summary.json`. Cada cenário inclui `typography-differences.html`, medições
do Word, editor e PDF em `typography-*.json`, `page-break-comparison.json`
e `return-geometry.json`. Qualquer diferença mensurável nos finais de linha
ou nas quebras de página entre editor e prévia reprova, inclusive no retorno.
Quando a geometria comprovada do Word difere da institucional, sua paginação
fica registrada apenas como referência. A pendência `visual-review` mantém o
estado bruto inconclusivo (saída 1) mesmo quando todas as verificações
automáticas passam. Compare as capturas e as páginas renderizadas e registre
a inspeção separadamente, preservando o resultado bruto.

A etapa `Gerar Documento` só é executada com `ALLOW_GENERATE=true`. Quando
executada, o runner exige o identificador exclusivo no campo real
`Complemento do Tipo Peça`, compara o payload `texto` ao HTML da prévia e abre
a peça pelo visualizador real. Respostas duplicadas do PDF são deduplicadas por
hash; HTTP 200 ou quantidade de páginas nunca bastam para aprovar o cenário.

## CT-06 — solicitação automática e cópia manual pelo RDS

O CT-06 usa a solicitação pelo Notepad por padrão. Com `CT06_REQUEST_MODE=notepad-clipboard`,
ele abre um novo documento no Bloco de Notas, digita `HH:mm:ss - Copiar Conteudo do arquivo <nome-do-arquivo>`,
seleciona o texto e executa `Ctrl+C`. A automação externa que monitora o
Windows Clipboard deve reconhecer o pedido, localizar o documento no computador
remoto e substituir o clipboard pelo conteúdo original. O runner distingue o
clipboard inicial, o pedido e a resposta. O pedido nunca é colado no editor.

Contrato da automação externa:

- Solicitação: `13:16:11 - Copiar Conteudo do arquivo AMOSTRA DIAGNOSTICA RDS DEC2026.docx`.
  O horário local é obtido a cada digitação, em formato de 24 horas.
  O monitor do RDS deve extrair o nome após `Copiar Conteudo do arquivo `.
- Resposta de sucesso: o conteúdo original copiado pelo aplicativo remoto.
  O monitor pode responder imediatamente. O CT-06 registra a sequência do
  clipboard antes do Ctrl+C e fecha a aba temporária sem salvar. Não exige
  reler o pedido: ignora o próprio comando e aguarda uma resposta nova e estável.
- Resposta de falha: texto iniciado por `RDS_ERROR:`, por exemplo
  `RDS_ERROR:FILE_NOT_FOUND`. O runner bloqueia a rodada sem colar o erro.
- Reserve o clipboard para a rodada: sem um identificador na resposta,
  o teste não consegue distinguir uma cópia alheia do documento solicitado.
  O arquivo pode estar somente no RDS. O pedido contém o nome, sem o caminho.

```powershell
Set-Location C:\projetos\judiciaria\judiciaria\playwright
$env:SCENARIOS='CT-06'
$env:CT06_REQUEST_MODE='notepad-clipboard'
$env:CT06_SOURCE_FILE='AMOSTRA DIAGNOSTICA RDS DEC2026.docx'
$env:CT06_ROUNDS='3'
$env:CT06_MANUAL_TIMEOUT_MS='180000'
npm.cmd run test:scenarios
```

Para manter o modo manual, defina `CT06_REQUEST_MODE=manual`. Nesse modo o
runner não abre o Notepad e não escreve no clipboard. O usuário copia o
documento pelo RDS quando o terminal informar `aguardando cópia manual`.

Também é possível iniciar uma rodada informando somente o nome do documento:

```cmd
executar-ct06.bat "AMOSTRA DIAGNOSTICA RDS DEC2026.docx"
```

O arquivo batch configura `CT-06`, usa o modo `notepad-clipboard`, executa uma
rodada e deixa o nome do documento disponível para o protocolo RDS.

Para a minuta de referência abaixo, o CT-06 também compara o editor e a
prévia ao DOCX original. A validação exige Python, o arquivo local com o
SHA-256 de referência e Poppler para renderizar as páginas. A pasta padrão
é `%USERPROFILE%\OneDrive - STJ- Superior Tribunal de Justiça\RDS-Testes`;
use `CT06_SOURCE_DIR` para indicar outra pasta. O pedido remoto continua
usando apenas o nome. Execute no PowerShell:

```powershell
$env:ALLOW_GENERATE='false'
.\executar-ct06.bat "ARESP 3364812MT (202602953590).docx"

# Rodada separada: inserir e excluir um item, desfazer e refazer as duas edições.
$env:CT06_EDIT_ROMAN='true'
try { .\executar-ct06.bat "ARESP 3364812MT (202602953590).docx" }
finally { Remove-Item Env:CT06_EDIT_ROMAN }
```

A conferência cobre os 68 blocos e nove parágrafos vazios ou os 63 blocos
e seis vazios, conforme o SHA-256 da revisão, os recuos e as linhas dos 36
itens romanos, as 42 datas e os 169 termos com barra.
Veja `ct06-formatting.json`, `ct06-pdf-formatting.json` e, na rodada de edição,
`ct06-edit-restored.json`. A verificação da requisição de prévia considera
as proteções de quebra de linha aplicadas só na saída. O retorno ao editor
e a restauração após desfazer continuam com comparação estrita.

Cada rodada do CT-06 grava vídeo e capturas da aba inteira, sem ocultar os
campos no ambiente local. O HTML e o JSON do editor, as células das tabelas,
o payload e o PDF ficam em `output/<run-id>/ct-06/round-<n>/`.

O observador é preparado antes de abrir o modal e confirmado no iframe ativo
antes da solicitação. No `PostRender` do TinyMCE, a automação registra um
listener passivo de captura na janela do iframe antes do listener do Angular.
Ele lê apenas o evento real do Ctrl+V da rodada e é removido ao final.
`clipboard-before.json` e `clipboard-wait.json` medem o Windows;
`ct06-paste-event.json` registra o que o Chromium entregou. Para cada formato
com conteúdo, os manifestos informam caminho, codificação, bytes e SHA-256 do
arquivo salvo na rodada. Os prefixos são `ct06-before-clipboard-` (estado
inicial), `ct06-after-clipboard-` (resposta) e `ct06-paste-` (evento real).
Os sufixos são `html.html`, `rtf.rtf` e `plain.txt`. Por exemplo, compare
`ct06-after-clipboard-rtf.rtf` com `ct06-paste-rtf.rtf`. O primeiro preserva
os bytes do RTF lido do Windows e o segundo registra a string do Chromium
em UTF-8. O evento inclui nome, tipo e tamanho dos arquivos disponibilizados.
`resultado.json` separa os perfis em `clipboard.after.profile` e
`clipboard.received`, com texto normalizado e células completas quando
mensuráveis. Os dados do Windows não substituem um evento ausente.

Com HTML, a referência estrutural vem do HTML. Sem HTML, `rtf-profile.cjs`
interpreta o corpo do RTF independentemente do Angular, excluindo cabeçalhos
e rodapés. O teste compara o texto normalizado completo, as dimensões da
grade, a posição, o texto e as mesclagens de cada célula. Propriedades
incertas ficam pendentes; texto puro não implica uma tabela com zero linhas.

No modo Notepad, `RDS_SOURCE_MISMATCH` interrompe antes da colagem se houver
indício de cópia local do Chromium ou se a amostra diagnóstica não começar
com seu título. Para outros documentos, a estabilidade do clipboard não
comprova a identidade do arquivo. Evite outras cópias durante a execução.

O cenário distingue `Reprovado por produto`, `Bloqueado por origem/ambiente`,
`Inconclusivo por falha da automação` (por exemplo, `CT06_PASTE_OBSERVER_NOT_READY`,
`CT06_PASTE_EVENT_NOT_OBSERVED`, `RDS_REQUEST_IN_EDITOR` ou
`EDITOR_CHANGED_DURING_WAIT`) e `Inconclusivo por gate pendente`. A auditoria
do PDF registra métricas e arquivos renderizados, mas não cria uma etapa manual.
`CLIPBOARD_UNCHANGED` significa que a cópia
manual não foi comprovada dentro do timeout. `RDS_RESPONSE_TIMEOUT` significa
que o comando foi publicado, mas a automação externa não entregou o conteúdo
solicitado. `RDS_RESPONSE_CHANGED` indica alteração entre detecção e colagem.
