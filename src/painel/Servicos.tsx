import { useState, type FormEvent } from 'react'
import { reais, supabase, useAcao, useConsulta } from '../lib'

type Servico = { id: number; nome: string; duracao_min: number; preco: number | null; ativo: boolean }

export function Servicos() {
  const { dados, erro, recarregar } = useConsulta<Servico[]>(() =>
    supabase.from('servicos').select().order('ativo', { ascending: false }).order('nome'))
  const [editando, setEditando] = useState<Servico | null>(null)
  const acao = useAcao()

  async function salvar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = e.currentTarget
    const f = new FormData(form)
    const valores = {
      nome: String(f.get('nome')).trim(), duracao_min: Number(f.get('duracao')), preco: f.get('preco') || null,
    }
    const ok = await acao.executar(() => editando
      ? supabase.from('servicos').update(valores).eq('id', editando.id)
      : supabase.from('servicos').insert(valores))
    if (ok) { form.reset(); setEditando(null); recarregar() }
  }
  async function alternar(s: Servico) {
    if (await acao.executar(() => supabase.from('servicos').update({ ativo: !s.ativo }).eq('id', s.id))) recarregar()
  }

  return (
    <>
      <h1>Serviços</h1>
      <form key={editando?.id ?? 'novo'} onSubmit={salvar} className="linha-form">
        <label className="cresce">Nome<input name="nome" defaultValue={editando?.nome} maxLength={120} required /></label>
        <label>Duração (min)
          <input name="duracao" type="number" min={5} max={720} defaultValue={editando?.duracao_min ?? 30} required />
        </label>
        <label>Preço (opcional)
          <input name="preco" type="number" min={0} step="0.01" defaultValue={editando?.preco ?? ''} />
        </label>
        <button className="principal" disabled={acao.ocupado}>{editando ? 'Salvar serviço' : 'Adicionar serviço'}</button>
        {editando && <button type="button" onClick={() => setEditando(null)}>Descartar edição</button>}
      </form>
      {(acao.erro || erro) && <p role="alert" className="erro">{acao.erro || erro}</p>}
      {dados?.length === 0 && <p>Nenhum serviço ainda. Adicione o primeiro acima para abrir a agenda aos clientes.</p>}
      <ul className="pauta">
        {dados?.map((s) => (
          <li key={s.id} className={s.ativo ? '' : 'inativo'}>
            <div className="cresce">
              <strong>{s.nome}</strong>
              <span>{s.duracao_min} min{s.preco !== null && `, ${reais(s.preco)}`}{!s.ativo && ', desativado'}</span>
            </div>
            <button onClick={() => setEditando(s)}>Editar</button>
            <button onClick={() => alternar(s)} disabled={acao.ocupado}>{s.ativo ? 'Desativar' : 'Reativar'}</button>
          </li>
        ))}
      </ul>
    </>
  )
}
