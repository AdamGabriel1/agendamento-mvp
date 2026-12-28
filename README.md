# Agendamento

Agendamento de atendimentos para clínica pequena, salão ou oficina. React + TypeScript + Vite, com Supabase.

| Endereço | Quem usa |
|---|---|
| `/` | Cliente: escolhe serviço, profissional, data e horário; recebe o código |
| `/#/cancelar` | Cliente: consulta e cancela pelo código |
| `/#/painel` | Equipe: agenda do dia, serviços, profissionais e horários |

## Rodar no seu computador

Precisa de Node 22+ e Docker aberto.

```sh
npm install
cp .env.example .env
npx supabase start   # banco, Auth e API locais; aplica as migrations
npm run dev          # http://127.0.0.1:5173
```

Depois, crie o primeiro profissional (abaixo) pelo Studio local: http://127.0.0.1:54323.
`npx supabase stop` desliga. `npx supabase db reset` apaga os dados locais e reaplica as migrations.

## Testes

Com o Supabase local ligado:

```sh
npx playwright install chromium   # só na primeira vez
npm test                          # compila, testa o banco e roda os fluxos no navegador
```

- `npm run test:banco`: regras, RLS e concorrência. Cria um banco próprio e o apaga no fim. `tests/supabase_local.sql` imita nele os papéis e o `auth` do Supabase.
- `npm run test:e2e`: cliente, profissional e disputa pelo mesmo horário, contra Auth e API locais. Ignora o `.env`, então nunca toca em produção, e apaga o que criou.
- `CHROME_PATH=/caminho/do/chrome` usa um Chrome já instalado.

## Primeiro profissional

1. No painel do Supabase: **Authentication > Users > Add user**. Informe e-mail e senha e marque a confirmação automática do e-mail.
2. No **SQL Editor**:

   ```sql
   insert into profissionais (nome, user_id)
   select 'Seu nome', id from auth.users where email = 'voce@exemplo.com';
   ```

   A resposta deve indicar 1 linha. Se indicar 0, o e-mail está diferente.
3. Entre em `/#/painel`.

Para os próximos, repita o passo 1 e vincule o e-mail em **Profissionais**, no painel do sistema.

## Criar o projeto Supabase novo

1. Em https://supabase.com/dashboard, crie um projeto só para este sistema. Prefira a região São Paulo.
2. Aplique as migrations (o `project-ref` está no endereço do projeto):

   ```sh
   npx supabase login
   npx supabase link --project-ref SEU_PROJECT_REF
   npx supabase db push
   ```
3. Em **Authentication**, nas configurações de cadastro, **desative novos cadastros de usuários**. O `config.jsonc` só vale para o ambiente local.
4. Crie o primeiro profissional, como acima.
5. No `.env`, ou nas variáveis da hospedagem, use a URL e a chave **publishable** do projeto. Nunca use a chave secreta no front-end.
6. `npm run build` gera `dist/`, que serve em qualquer hospedagem estática.

## Mudar a antecedência de cancelamento

```sql
update configuracoes set antecedencia_cancelamento_min = 180; -- em minutos
```

## Antes de divulgar a página

**CAPTCHA pendente.** Hoje qualquer pessoa pode encher a agenda com reservas falsas. O CAPTCHA do Supabase Auth não cobre a função `agendar`: será preciso validar o token em uma Edge Function e tirar do papel `anon` a permissão de chamar `agendar` diretamente.
