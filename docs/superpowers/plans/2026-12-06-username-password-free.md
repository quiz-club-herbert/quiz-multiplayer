# Plano: acesso privado por usuário e senha

## Objetivo

Permitir que convidados entrem com nome e senha criados pelo administrador; permitir que mudem a própria senha; permitir ao administrador redefinir senhas e remover acesso. Manter Firebase Spark e limites gratuitos sem billing.

## Arquitetura

- Firebase Auth Email/Password usa um endereço sintético interno derivado do nome; o jogador só vê o nome.
- A conta Google `qquizherbert@gmail.com` é o único administrador.
- Cloudflare Workers Free recebe operações administrativas e guarda a chave do service account como secret. O navegador nunca recebe credenciais administrativas.
- Firestore `members/{uid}` é a lista de convidados; regras autorizam só admin ou UID ativo.
- GitHub Pages continua no modo de demonstração até Auth, Worker e regras estarem configurados.

## Tarefas

1. Expandir o serviço de autenticação para usuário/senha, admin Google, autorização por membership e mudança de senha.
2. Criar API client e painel admin para listar, criar, redefinir e revogar contas.
3. Criar Worker para validar ID tokens, criar/atualizar/remover contas Firebase e gerir membership docs. Guardar secrets fora do repo.
4. Substituir regras fechadas por regras de membership validadas, mantendo modo fechado até publicar.
5. Atualizar variáveis, workflow e guias de configuração; manter Spark, Pages e Worker Free.
6. Verificar testes, build, regras, Worker e o browser smoke flow; publicar somente após configuração segura.

## Guardrails

- Não ativar billing, cartão, trial, Blaze nem Worker Paid.
- Não publicar `.env`, service account key, tokens OAuth ou senhas.
- Não permitir signup público; o Worker administra contas.
- Até Auth/Worker/regras estarem prontos, o banco permanece fechado.
