-- Etapa 2: vínculo entre login e profissional, feito pelo painel.

-- A equipe não lê auth.users; esta função resolve o e-mail por ela. E-mail vazio remove o vínculo.
create function public.vincular_login(p_profissional_id bigint, p_email text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_email text := lower(nullif(btrim(p_email), ''));
  v_user uuid;
begin
  if not public.eh_equipe() then
    raise exception 'Apenas a equipe pode vincular logins.';
  end if;
  if v_email is not null then
    select u.id into v_user from auth.users u where lower(u.email) = v_email;
    if v_user is null then
      raise exception 'Nenhum login com este e-mail. Crie o usuário no painel do Supabase primeiro.';
    end if;
  end if;
  update public.profissionais set user_id = v_user where id = p_profissional_id;
  if not found then
    raise exception 'Profissional não encontrado.';
  end if;
exception when unique_violation then
  raise exception 'Este login já está vinculado a outro profissional.';
end;
$$;

revoke execute on function public.vincular_login(bigint, text) from public, anon, authenticated;
grant execute on function public.vincular_login(bigint, text) to authenticated;

-- Ninguém tira o próprio acesso: assim sempre resta alguém que entra no painel.
create function public.proteger_proprio_acesso() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if old.user_id = auth.uid() and (not new.ativo or new.user_id is distinct from old.user_id) then
    raise exception 'Você não pode desativar o próprio cadastro nem remover o próprio login.';
  end if;
  return new;
end;
$$;
revoke execute on function public.proteger_proprio_acesso() from public, anon, authenticated;

create trigger proteger_proprio_acesso before update on public.profissionais
  for each row execute function public.proteger_proprio_acesso();
