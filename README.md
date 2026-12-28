# Agendamento

Etapa 1 de 6: banco, trava de sobreposição e RLS.

- `supabase/migrations/`: esquema, permissões e funções
- `tests/banco.test.js`: testes do banco
- `tests/supabase_local.sql`: imita, só nos testes, os papéis e o `auth` do Supabase

## Rodar os testes

Precisa de Node 22+ e Postgres 15+ com `btree_gist`. Com Docker:

```sh
docker run -d --name pg-agendamento -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16
npm install
npm run test:banco
```

Outro servidor: defina `DATABASE_URL` com um usuário que possa criar bancos e papéis.
Os testes criam um banco próprio e o apagam no fim. Não aponte para um Supabase em uso.

## Primeiro acesso ao painel

Depois de criar o usuário no Supabase Auth, vincule-o pelo SQL Editor:

```sql
insert into profissionais (nome, user_id)
select 'Seu nome', id from auth.users where email = 'voce@exemplo.com';
```

Os próximos profissionais são cadastrados pelo painel (etapa 2).
