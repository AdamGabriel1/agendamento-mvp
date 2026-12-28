-- Etapa 1: modelagem, trava de sobreposição e RLS.
-- anon não acessa nenhuma tabela: tudo passa pelas funções no fim deste arquivo.

create extension if not exists btree_gist with schema extensions;

-- ---------------------------------------------------------------- tabelas

create table public.servicos (
  id bigint generated always as identity primary key,
  nome text not null check (length(btrim(nome)) between 1 and 120),
  duracao_min int not null check (duracao_min between 5 and 720),
  preco numeric(10,2) check (preco >= 0),
  ativo boolean not null default true
);

create table public.profissionais (
  id bigint generated always as identity primary key,
  nome text not null check (length(btrim(nome)) between 1 and 120),
  ativo boolean not null default true,
  user_id uuid unique references auth.users (id) on delete set null
);

create table public.horarios_trabalho (
  id bigint generated always as identity primary key,
  profissional_id bigint not null references public.profissionais (id),
  dia_semana smallint not null check (dia_semana between 0 and 6), -- 0 = domingo
  hora_inicio time not null,
  hora_fim time not null,
  check (hora_fim > hora_inicio),
  unique (profissional_id, dia_semana, hora_inicio)
);

create table public.agendamentos (
  id bigint generated always as identity primary key,
  servico_id bigint not null references public.servicos (id),
  profissional_id bigint not null references public.profissionais (id),
  inicio timestamptz not null,
  fim timestamptz not null,
  cliente_nome text not null check (length(btrim(cliente_nome)) between 2 and 120),
  cliente_telefone text not null check (cliente_telefone ~ '^[0-9]{10,13}$'),
  cliente_email text check (length(cliente_email) <= 254 and cliente_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  -- 12 dígitos hexadecimais = 48 bits aleatórios (os 12 primeiros do uuid v4 são todos aleatórios)
  codigo_confirmacao text not null unique
    default upper(left(replace(gen_random_uuid()::text, '-', ''), 12)),
  status text not null default 'agendado'
    check (status in ('agendado', 'realizado', 'faltou', 'cancelado')),
  criado_em timestamptz not null default now(),
  check (fim > inicio),
  -- A garantia contra reserva dupla. Intervalo [inicio, fim): 9h-10h e 10h-11h convivem.
  constraint agendamentos_sem_sobreposicao exclude using gist (
    profissional_id with =,
    tstzrange(inicio, fim) with &&
  ) where (status <> 'cancelado')
);

create table public.configuracoes (
  id boolean primary key default true check (id), -- uma única linha
  antecedencia_cancelamento_min int not null default 120 check (antecedencia_cancelamento_min >= 0)
);
insert into public.configuracoes default values;

-- ---------------------------------------------------------------- permissões e RLS

-- O Supabase concede tudo a anon/authenticated por padrão; aqui zeramos e concedemos o mínimo.
revoke all on public.servicos, public.profissionais, public.horarios_trabalho,
  public.agendamentos, public.configuracoes from public, anon, authenticated;

-- Sem delete em serviços, profissionais e agendamentos: o histórico é preservado.
grant select, insert, update on public.servicos, public.profissionais to authenticated;
grant select, insert, update, delete on public.horarios_trabalho to authenticated;
grant select, update (status) on public.agendamentos to authenticated;
grant select, update (antecedencia_cancelamento_min) on public.configuracoes to authenticated;

-- Ter login não basta: precisa estar vinculado a um profissional ativo.
create function public.eh_equipe() returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.profissionais where user_id = auth.uid() and ativo);
$$;

alter table public.servicos enable row level security;
alter table public.profissionais enable row level security;
alter table public.horarios_trabalho enable row level security;
alter table public.agendamentos enable row level security;
alter table public.configuracoes enable row level security;

create policy equipe on public.servicos to authenticated
  using ((select public.eh_equipe())) with check ((select public.eh_equipe()));
create policy equipe on public.profissionais to authenticated
  using ((select public.eh_equipe())) with check ((select public.eh_equipe()));
create policy equipe on public.horarios_trabalho to authenticated
  using ((select public.eh_equipe())) with check ((select public.eh_equipe()));
create policy equipe on public.agendamentos to authenticated
  using ((select public.eh_equipe())) with check ((select public.eh_equipe()));
create policy equipe on public.configuracoes to authenticated
  using ((select public.eh_equipe())) with check ((select public.eh_equipe()));

-- ---------------------------------------------------------------- funções públicas

create function public.listar_servicos()
returns table (id bigint, nome text, duracao_min int, preco numeric)
language sql stable security definer set search_path = ''
as $$
  select s.id, s.nome, s.duracao_min, s.preco from public.servicos s where s.ativo order by s.nome;
$$;

create function public.listar_profissionais()
returns table (id bigint, nome text)
language sql stable security definer set search_path = ''
as $$
  select p.id, p.nome from public.profissionais p where p.ativo order by p.nome;
$$;

-- Única definição de "horário válido": futuro, até 60 dias, dentro do expediente, a cada 15 min e livre.
create function public.horarios_livres(p_servico_id bigint, p_profissional_id bigint, p_data date)
returns table (inicio timestamptz)
language sql stable security definer set search_path = ''
as $$
  select distinct v.ini
  from public.servicos s
  join public.profissionais p on p.id = p_profissional_id and p.ativo
  join public.horarios_trabalho h
    on h.profissional_id = p.id and h.dia_semana = extract(dow from p_data)
  cross join lateral make_interval(mins => s.duracao_min) as d(duracao)
  cross join lateral generate_series(
    p_data + h.hora_inicio, p_data + h.hora_fim - d.duracao, interval '15 minutes') as g(hora_local)
  cross join lateral (select g.hora_local at time zone 'America/Manaus') as v(ini)
  where s.id = p_servico_id and s.ativo
    and v.ini > now()
    and p_data <= (now() at time zone 'America/Manaus')::date + 60
    and not exists (
      select 1 from public.agendamentos a
      where a.profissional_id = p.id and a.status <> 'cancelado'
        and tstzrange(a.inicio, a.fim) && tstzrange(v.ini, v.ini + d.duracao))
  order by 1;
$$;

create function public.agendar(
  p_servico_id bigint, p_profissional_id bigint, p_inicio timestamptz,
  p_nome text, p_telefone text, p_email text default null)
returns table (codigo text, inicio timestamptz, fim timestamptz)
language plpgsql security definer set search_path = ''
as $$
begin
  -- Enfileira pedidos do mesmo profissional. Sem isto a constraint ainda protege,
  -- mas dois inserts simultâneos podem terminar em deadlock em vez de mensagem clara.
  perform 1 from public.profissionais where id = p_profissional_id for no key update;

  if not exists (
    select 1 from public.horarios_livres(
      p_servico_id, p_profissional_id, (p_inicio at time zone 'America/Manaus')::date) h
    where h.inicio = p_inicio
  ) then
    raise exception 'Este horário não está disponível. Escolha outro.';
  end if;

  return query
    insert into public.agendamentos as a
      (servico_id, profissional_id, inicio, fim, cliente_nome, cliente_telefone, cliente_email)
    select s.id, p_profissional_id, p_inicio, p_inicio + make_interval(mins => s.duracao_min),
      btrim(p_nome), regexp_replace(p_telefone, '[^0-9]', '', 'g'), nullif(btrim(p_email), '')
    from public.servicos s where s.id = p_servico_id
    returning a.codigo_confirmacao, a.inicio, a.fim;
exception
  when exclusion_violation then
    raise exception 'Este horário não está disponível. Escolha outro.';
  when check_violation or not_null_violation then
    raise exception 'Confira os dados: nome, telefone com DDD e e-mail (se informado).';
end;
$$;

create function public.consultar_agendamento(p_codigo text)
returns table (servico text, profissional text, inicio timestamptz, fim timestamptz, status text)
language sql stable security definer set search_path = ''
as $$
  select s.nome, p.nome, a.inicio, a.fim, a.status
  from public.agendamentos a
  join public.servicos s on s.id = a.servico_id
  join public.profissionais p on p.id = a.profissional_id
  where a.codigo_confirmacao = upper(regexp_replace(p_codigo, '[^0-9A-Za-z]', '', 'g'));
$$;

revoke execute on function public.eh_equipe(), public.listar_servicos(), public.listar_profissionais(),
  public.horarios_livres(bigint, bigint, date),
  public.agendar(bigint, bigint, timestamptz, text, text, text),
  public.consultar_agendamento(text) from public, anon, authenticated;
grant execute on function public.eh_equipe() to authenticated;
grant execute on function public.listar_servicos(), public.listar_profissionais(),
  public.horarios_livres(bigint, bigint, date),
  public.agendar(bigint, bigint, timestamptz, text, text, text),
  public.consultar_agendamento(text) to anon, authenticated;
