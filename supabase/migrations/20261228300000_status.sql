-- Etapa 5: regras de mudança de status na agenda.

-- Cancelado só volta para agendado; aí a constraint recusa se a vaga já foi tomada.
-- Protege também contra tela desatualizada: marcar "realizado" no que o cliente acabou de cancelar.
create function public.validar_status() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if old.status = 'cancelado' and new.status not in ('cancelado', 'agendado') then
    raise exception 'Este agendamento foi cancelado. Reative-o antes de mudar a situação.';
  end if;
  return new;
end;
$$;
revoke execute on function public.validar_status() from public, anon, authenticated;

create trigger validar_status before update of status on public.agendamentos
  for each row execute function public.validar_status();
