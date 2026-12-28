import { useState } from 'react'
import { dataManaus, diaPorExtenso, hora, supabase, useAcao, useConsulta } from '../lib'

type Status = 'agendado' | 'realizado' | 'faltou' | 'cancelado'
type Item = {
  id: number; inicio: string; fim: string; status: Status
  cliente_nome: string; cliente_telefone: string; cliente_email: string | null
  servicos: { nome: string }; profissionais: { nome: string }
}

const ACOES: Record<Status, [Status, string][]> = {
  agendado: [['realizado', 'Realizado'], ['faltou', 'Faltou'], ['cancelado', 'Cancelar']],
  realizado: [['agendado', 'Desfazer']],
  faltou: [['agendado', 'Desfazer']],
  cancelado: [['agendado', 'Reativar']],
}
const somarDias = (dia: string, n: number) =>
  new Date(Date.parse(`${dia}T00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

export function Agenda() {
  const [dia, setDia] = useState(dataManaus())
  return (
    <>
      <h1>{diaPorExtenso(`${dia}T12:00-04:00`)}</h1>
      <div className="linha-form">
        <button onClick={() => setDia(somarDias(dia, -1))}>Dia anterior</button>
        <button onClick={() => setDia(dataManaus())}>Hoje</button>
        <button onClick={() => setDia(somarDias(dia, 1))}>Próximo dia</button>
        <label>Ir para<input type="date" value={dia} onChange={(e) => e.target.value && setDia(e.target.value)} /></label>
      </div>
      <Dia key={dia} dia={dia} />
    </>
  )
}

function Dia({ dia }: { dia: string }) {
  const { dados, erro, recarregar } = useConsulta<Item[]>(() =>
    supabase.from('agendamentos')
      .select('id, inicio, fim, status, cliente_nome, cliente_telefone, cliente_email, servicos(nome), profissionais(nome)')
      .gte('inicio', `${dia}T00:00-04:00`).lt('inicio', `${somarDias(dia, 1)}T00:00-04:00`)
      .order('inicio').order('id').overrideTypes<Item[], { merge: false }>())
  const acao = useAcao()
  async function mudar(id: number, status: Status) {
    await acao.executar(() => supabase.from('agendamentos').update({ status }).eq('id', id))
    recarregar() // também quando falha: a tela podia estar desatualizada
  }
  return (
    <>
      {(acao.erro || erro) && <p role="alert" className="erro">{acao.erro || erro}</p>}
      {dados?.length === 0 && <p>Nenhum agendamento neste dia.</p>}
      <ul className="agenda">
        {dados?.map((a) => (
          <li key={a.id} className={a.status}>
            <span className="hora numero">{hora(a.inicio)}<small>até {hora(a.fim)}</small></span>
            <div className="corpo">
              <strong>{a.cliente_nome}</strong>
              <span>{a.servicos.nome} com {a.profissionais.nome}</span>
              <span className="numero"><a href={`tel:+${a.cliente_telefone.length > 11 ? '' : '55'}${a.cliente_telefone}`}>{a.cliente_telefone}</a> {a.cliente_email}</span>
            </div>
            <span className="situacao">{a.status}</span>
            <div className="acoes">
              {ACOES[a.status].map(([status, rotulo]) => (
                <button key={status} disabled={acao.ocupado} aria-label={`${rotulo}: ${a.cliente_nome}, ${hora(a.inicio)}`}
                  onClick={() => mudar(a.id, status)}>{rotulo}</button>
              ))}
            </div>
          </li>
        ))}
      </ul>
      <button onClick={recarregar}>Atualizar agenda</button>
    </>
  )
}
