import type { FormEvent } from 'react'
import { supabase, useAcao, useConsulta } from '../lib'

type Horario = { id: number; dia_semana: number; hora_inicio: string; hora_fim: string }
type Profissional = { id: number; nome: string; ativo: boolean; user_id: string | null; horarios_trabalho: Horario[] }

const DIAS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado']

export function Profissionais() {
  const { dados, erro, recarregar } = useConsulta<Profissional[]>(() =>
    supabase.from('profissionais').select('*, horarios_trabalho(*)')
      .order('ativo', { ascending: false }).order('nome')
      .order('dia_semana', { referencedTable: 'horarios_trabalho' })
      .order('hora_inicio', { referencedTable: 'horarios_trabalho' }))
  const acao = useAcao()

  async function adicionar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = e.currentTarget
    const nome = String(new FormData(form).get('nome')).trim()
    if (await acao.executar(() => supabase.from('profissionais').insert({ nome }))) { form.reset(); recarregar() }
  }

  return (
    <>
      <h1>Profissionais</h1>
      <form onSubmit={adicionar} className="linha-form">
        <label className="cresce">Nome<input name="nome" maxLength={120} required /></label>
        <button className="principal" disabled={acao.ocupado}>Adicionar profissional</button>
      </form>
      {(acao.erro || erro) && <p role="alert" className="erro">{acao.erro || erro}</p>}
      <ul className="pauta">
        {dados?.map((p) => <Ficha key={p.id} p={p} recarregar={recarregar} />)}
      </ul>
    </>
  )
}

function Ficha({ p, recarregar }: { p: Profissional; recarregar: () => void }) {
  const acao = useAcao()
  async function gravar(fazer: Parameters<typeof acao.executar>[0]) {
    const ok = await acao.executar(fazer)
    if (ok) recarregar()
    return ok
  }
  function renomear(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const nome = String(new FormData(e.currentTarget).get('nome')).trim()
    gravar(() => supabase.from('profissionais').update({ nome }).eq('id', p.id))
  }
  async function vincular(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = e.currentTarget
    const p_email = String(new FormData(form).get('email'))
    if (await gravar(() => supabase.rpc('vincular_login', { p_profissional_id: p.id, p_email }))) form.reset()
  }
  function adicionarHorario(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    gravar(() => supabase.from('horarios_trabalho').insert({
      profissional_id: p.id, dia_semana: Number(f.get('dia')), hora_inicio: f.get('inicio'), hora_fim: f.get('fim'),
    }))
  }

  const semana = DIAS.filter((_, d) => p.horarios_trabalho.some((h) => h.dia_semana === d))
  return (
    <li className={p.ativo ? '' : 'inativo'}>
      <details>
        <summary>
          <strong>{p.nome}</strong>
          <span>
            {!p.ativo && 'Desativado. '}
            {p.user_id ? 'Com login. ' : 'Sem login. '}
            {semana.length ? `Atende: ${semana.join(', ')}.` : 'Sem horários: não aparece vaga para clientes.'}
          </span>
        </summary>
        {acao.erro && <p role="alert" className="erro">{acao.erro}</p>}

        <h2>Horários da semana</h2>
        <ul className="horarios">
          {p.horarios_trabalho.map((h) => (
            <li key={h.id}>
              <span>{DIAS[h.dia_semana]}</span>
              <span className="numero">{h.hora_inicio.slice(0, 5)} às {h.hora_fim.slice(0, 5)}</span>
              <button disabled={acao.ocupado}
                aria-label={`Remover ${DIAS[h.dia_semana]} das ${h.hora_inicio.slice(0, 5)}`}
                onClick={() => gravar(() => supabase.from('horarios_trabalho').delete().eq('id', h.id))}>Remover</button>
            </li>
          ))}
        </ul>
        <form onSubmit={adicionarHorario} className="linha-form">
          <label>Dia
            <select name="dia" defaultValue={1}>{DIAS.map((d, i) => <option key={d} value={i}>{d}</option>)}</select>
          </label>
          <label>Início<input name="inicio" type="time" defaultValue="08:00" required /></label>
          <label>Fim<input name="fim" type="time" defaultValue="12:00" required /></label>
          <button disabled={acao.ocupado}>Adicionar horário</button>
        </form>
        <p className="dica">Para o almoço, cadastre dois períodos no mesmo dia. Mudanças aqui não alteram agendamentos já feitos.</p>

        <h2>Cadastro</h2>
        <form onSubmit={renomear} className="linha-form">
          <label className="cresce">Nome<input name="nome" defaultValue={p.nome} maxLength={120} required /></label>
          <button disabled={acao.ocupado}>Salvar nome</button>
        </form>
        {p.user_id
          ? <button disabled={acao.ocupado}
              onClick={() => gravar(() => supabase.rpc('vincular_login', { p_profissional_id: p.id, p_email: null }))}>
              Remover login
            </button>
          : <form onSubmit={vincular} className="linha-form">
              <label className="cresce">E-mail do login, já criado no Supabase
                <input name="email" type="email" required />
              </label>
              <button disabled={acao.ocupado}>Vincular login</button>
            </form>}
        <button disabled={acao.ocupado}
          onClick={() => gravar(() => supabase.from('profissionais').update({ ativo: !p.ativo }).eq('id', p.id))}>
          {p.ativo ? 'Desativar profissional' : 'Reativar profissional'}
        </button>
      </details>
    </li>
  )
}
