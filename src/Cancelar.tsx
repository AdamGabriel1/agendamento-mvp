import { useState, type FormEvent } from 'react'
import { diaPorExtenso, hora, mensagem, supabase, useAcao } from './lib'

type Agendamento = { servico: string; profissional: string; inicio: string; fim: string; status: string }

export function Cancelar() {
  const [codigo, setCodigo] = useState('')
  const [ag, setAg] = useState<Agendamento>()
  const [erro, setErro] = useState('')
  const [buscando, setBuscando] = useState(false)
  const acao = useAcao()

  async function buscar(c: string) {
    setErro('')
    setBuscando(true)
    const { data, error } = await supabase.rpc('consultar_agendamento', { p_codigo: c })
    setBuscando(false)
    setCodigo(c)
    setAg(data?.[0])
    if (error) setErro(mensagem(error))
    else if (!data.length) setErro('Código não encontrado. Confira e digite de novo.')
  }
  function enviar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    acao.limpar()
    buscar(String(new FormData(e.currentTarget).get('codigo')))
  }
  async function cancelar() {
    if (await acao.executar(() => supabase.rpc('cancelar_agendamento', { p_codigo: codigo }))) await buscar(codigo)
  }

  return (
    <main className="folha">
      <h1>Seu agendamento</h1>
      <form onSubmit={enviar} className="linha-form">
        <label className="cresce">Código de confirmação
          <input name="codigo" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={20}
            placeholder="ABCD-1234-EF56" required />
        </label>
        <button className="principal" disabled={buscando}>Consultar</button>
      </form>
      {erro && <p role="alert" className="erro">{erro}</p>}
      {ag && (
        <section className="folheto" aria-live="polite">
          <h2>{diaPorExtenso(ag.inicio)}, das {hora(ag.inicio)} às {hora(ag.fim)}</h2>
          <p>{ag.servico} com {ag.profissional}</p>
          <p>Situação: <strong>{ag.status}</strong></p>
          {acao.erro && <p role="alert" className="erro">{acao.erro}</p>}
          {ag.status === 'agendado' && (
            <button onClick={cancelar} disabled={acao.ocupado || buscando}>Cancelar agendamento</button>
          )}
        </section>
      )}
      <p className="rodape"><a href="#/">Fazer um novo agendamento</a></p>
    </main>
  )
}
