# Automação de integração das tabelas do editor Judiciária

O executor usa `playwright-core` por meio do conector local `login-judiciaria-local` e se conecta ao Chromium existente em `127.0.0.1:9222`. Ele trabalha no editor real do processo `202304017207` e não cria componente auxiliar.

```powershell
Set-Location C:\projetos\judiciaria\judiciaria\playwright
node .\run-scenarios.cjs
```

Para executar um subconjunto reproduzível, use `SCENARIOS=CT-01,CT-02` (os
valores aceitos são CT-01 a CT-05). A suíte conecta-se somente à aba real do
Chromium em `127.0.0.1:9222`; não abre contexto, componente ou página auxiliar.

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
