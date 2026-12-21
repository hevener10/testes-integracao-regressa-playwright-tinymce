global sonar: sqa\_04058dd0136e75551cc0e818df34fca5bf6b2e5c

global sonar: squ\_3ba34d326614fc3cf64dc997ba3354e543092b8c

gitstj: glpat-LZINz5nGfLKvV16AndlM0m86MQp1OjlsCA.01.0y0usxkkp

powershell -NoProfile -ExecutionPolicy Bypass -File C:\\projetos\\sonar\\run-sonar-contrato-release.ps1 -Projects web -TokenEnvName SONAR\_ADMIN\_TOKEN\_REMOTO



powershell -NoProfile -ExecutionPolicy Bypass -File C:\\projetos\\sonar\\run-sonar-contrato-release.ps1 -Projects service -TokenEnvName SONAR\_ADMIN\_TOKEN\_REMOTO





hotfix/correcoes-06-07-2026



release/2.1.8



apagando worktree

git worktree remove "C:/projetos/sonar/worktrees/judiciaria-gestor-service-develop-20260703-0100"







git worktree remove 'C:/projetos/sonar/worktrees/judiciaria-gestor-web-contrato'





cannot delete branch 'contrato' used by worktree at 'C:/projetos/sonar/worktrees/judiciaria-gestor-web-contrato'

