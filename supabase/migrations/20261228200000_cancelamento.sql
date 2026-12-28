-- Etapa 4: cancelamento pelo cliente, com o código.

create function public.cancelar_agendamento(p_codigo text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v public.agendamentos;
  v_min int := (select antecedencia_cancelamento_min from public.configuracoes);
begin
  -- for update: dois cancelamentos, ou cancelar e marcar status, não se atropelam.
  select * into v from public.agendamentos
  where codigo_confirmacao = upper(regexp_replace(p_codigo, '[^0-9A-Za-z]', '', 'g')) for update;

  if not found then
    raise exception 'Código não encontrado. Confira e digite de novo.';
  elsif v.status = 'cancelado' then
    raise exception 'Este agendamento já foi cancelado.';
  elsif v.status <> 'agendado' or v.inicio <= now() then
    raise exception 'Este agendamento não pode mais ser cancelado.';
  elsif v.inicio < now() + make_interval(mins => v_min) then
    raise exception 'O cancelamento exige % de antecedência. Fale com o estabelecimento.',
      case when v_min % 60 <> 0 then v_min || ' minutos'
           when v_min = 60 then '1 hora'
           else v_min / 60 || ' horas' end;
  end if;

  update public.agendamentos set status = 'cancelado' where id = v.id;
end;
$$;

revoke execute on function public.cancelar_agendamento(text) from public, anon, authenticated;
grant execute on function public.cancelar_agendamento(text) to anon, authenticated;
