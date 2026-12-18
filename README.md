# Automação de integração das tabelas do editor Judiciária

O executor usa `playwright-core` por meio do conector local `login-judiciaria-local` e se conecta ao Chromium existente em `127.0.0.1:9222`. Ele trabalha no editor real do processo `202304017207` e não cria componente auxiliar.

```powershell
Set-Location C:\projetos\judiciaria\judiciaria\playwright
node .\run-scenarios.cjs
```

Para executar um subconjunto reproduzível, use `SCENARIOS=CT-01,CT-02` (os
valores aceitos são CT-01 a CT-06). A suíte conecta-se ao Chromium existente em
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

Por segurança, `Gerar Documento` não é acionado por padrão, pois junta uma peça ao processo. A automação registra essa etapa como pendente. Só deve ser habilitada em uma execução explicitamente autorizada:

```powershell
$env:ALLOW_GENERATE='true'
node .\run-scenarios.cjs
```

Se a função real de divisão não estiver disponível na interface, o cenário será registrado como `Bloqueado — funcionalidade de divisão não encontrada no componente real`. O executor não inventa botões nem injeta HTML para substituir a cópia nativa.

Os status são separados entre defeito do produto (`Reprovado`), bloqueio da
origem/ambiente (`Bloqueado`) e cobertura pendente (`Inconclusivo`). A captura
contínua do editor usa `Page.startScreencast`, sem máscara; ela não cobre os
aplicativos desktop nativos. Por isso cada execução registra uma pendência
`native-origin-video` até que a cópia Excel/Word/Notepad/Word Online seja
capturada no mesmo vídeo por uma sessão Windows que permita captura dessas
janelas.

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
  Aguarde pelo menos 500 ms após detectar o comando antes de substituir o
  clipboard. Se o pedido não puder ser confirmado, o teste bloqueia a rodada
  com `RDS_REQUEST_CLIPBOARD_NOT_CONFIRMED` em vez de assumir a origem.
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

Cada rodada do CT-06 grava o vídeo e as capturas da aba inteira, sem máscaras,
inclusive durante a abertura do modal e a prévia. O HTML e o JSON do editor,
as datas, as células das tabelas e o payload da prévia ficam visíveis nos arquivos.
Os valores de HTML, RTF e texto disponíveis no clipboard inicial, na resposta
e no evento `paste` ficam em `ct06-before-clipboard-*`, `ct06-after-clipboard-*`
e `ct06-paste-*`. Os manifestos registram formatos, nomes de arquivos, tamanhos
e hashes. A gravação é automática nos modos manual e Notepad.

O cenário distingue `Reprovado por produto`, `Bloqueado por origem/ambiente` e
`Inconclusivo por gate pendente`. `CLIPBOARD_UNCHANGED` significa que a cópia
manual não foi comprovada dentro do timeout. `RDS_RESPONSE_TIMEOUT` significa
que o comando foi publicado, mas a automação externa não entregou o conteúdo
solicitado. `RDS_RESPONSE_CHANGED` indica alteração entre detecção e colagem.
A captura de vídeo é da aba
Chromium; janelas nativas do RDS dependem das permissões de captura do Windows.
