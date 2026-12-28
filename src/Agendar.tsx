import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { dataManaus, diaPorExtenso, ESTABELECIMENTO, formatarCodigo, hora, mensagem, reais, supabase, useConsulta } from './lib'

type Servico = { id: number; nome: string; duracao_min: number; preco: number | null }
type Profissional = { id: number; nome: string }
type Confirmacao = { codigo: string; inicio: string; fim: string }

export function Agendar() {
  const servicos = useConsulta<Servico[]>(() => supabase.rpc('listar_servicos'))
  const profissionais = useConsulta<Profissional[]>(() => supabase.rpc('listar_profissionais'))
  const [servico, setServico] = useState<Servico>()
  const [prof, setProf] = useState<Profissional>()
  const [dia, setDia] = useState('')
  const [inicio, setInicio] = useState('')
  const [tentativa, setTentativa] = useState(0)
  const [erro, setErro] = useState('')
  const [ocupado, setOcupado] = useState(false)
  const [feito, setFeito] = useState<Confirmacao>()

  // Trocar qualquer escolha invalida o horário marcado.
  const escolher = <T,>(definir: (v: T) => void) => (v: T) => { definir(v); setInicio(''); setErro('') }

  async function agendar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    setErro('')
    setOcupado(true)
    const { data, error } = await supabase.rpc('agendar', {
      p_servico_id: servico!.id, p_profissional_id: prof!.id, p_inicio: inicio,
      p_nome: f.get('nome'), p_telefone: f.get('telefone'), p_email: f.get('email'),
    })
    setOcupado(false)
    if (!error) return setFeito(data[0])
    setErro(mensagem(error))
    setTentativa((t) => t + 1) // recarrega as vagas: a escolhida pode ter sido tomada
  }

  if (feito) return <Confirmado c={feito} servico={servico!.nome} prof={prof!.nome} />
  const falha = servicos.erro || profissionais.erro
  const vazio = servicos.dados?.length === 0 || profissionais.dados?.length === 0
  return (
    <main className="folha">
      <h1>Agende seu horário<br />{ESTABELECIMENTO}</h1>
      {falha && <p role="alert" className="erro">{falha}</p>}
      {vazio && <p>A agenda ainda não está aberta. Entre em contato com o estabelecimento.</p>}
      {servicos.dados && profissionais.dados && !vazio && (
        <form onSubmit={agendar}>
          <Opcoes titulo="Serviço" nome="servico" itens={servicos.dados} atual={servico} aoMudar={escolher(setServico)}
            detalhe={(s) => `${s.duracao_min} min${s.preco !== null ? `, ${reais(s.preco)}` : ''}`} />
          <Opcoes titulo="Profissional" nome="profissional" itens={profissionais.dados} atual={prof} aoMudar={escolher(setProf)} />
          <fieldset>
            <legend>Dia e horário</legend>
            <label className="data">Data
              <input type="date" value={dia} min={dataManaus()} max={dataManaus(60)} required
                onChange={(e) => escolher(setDia)(e.target.value)} />
            </label>
            {servico && prof && dia
              ? <Vagas key={`${servico.id}|${prof.id}|${dia}|${tentativa}`} servico={servico.id} prof={prof.id} dia={dia}
                  atual={inicio} aoMudar={setInicio} />
              : <p className="dica">Escolha serviço, profissional e data para ver os horários livres.</p>}
          </fieldset>
          <fieldset className="pilha">
            <legend>Seus dados</legend>
            <label>Nome<input name="nome" autoComplete="name" minLength={2} maxLength={120} required /></label>
            <label>Telefone com DDD
              <input name="telefone" type="tel" autoComplete="tel" placeholder="(92) 99999-0000" required />
            </label>
            <label>E-mail (opcional)<input name="email" type="email" autoComplete="email" maxLength={254} /></label>
          </fieldset>
          {erro && <p role="alert" className="erro">{erro}</p>}
          <button className="principal grande" disabled={ocupado || !inicio}>
            {inicio ? `Agendar ${diaPorExtenso(inicio)}, ${hora(inicio)}` : 'Escolha um horário para agendar'}
          </button>
        </form>
      )}
      <p className="rodape"><a href="#/cancelar">Consultar ou cancelar um agendamento</a></p>
    </main>
  )
}

function Opcoes<T extends { id: number; nome: string }>({ titulo, nome, itens, atual, aoMudar, detalhe }: {
  titulo: string; nome: string; itens: T[]; atual?: T; aoMudar: (v: T) => void; detalhe?: (v: T) => ReactNode
}) {
  return (
    <fieldset>
      <legend>{titulo}</legend>
      <div className="opcoes">
        {itens.map((i) => (
          <label key={i.id}>
            <input type="radio" name={nome} checked={atual?.id === i.id} onChange={() => aoMudar(i)} required />
            <span className="marca">{i.nome}</span>
            {detalhe && <span className="numero detalhe">{detalhe(i)}</span>}
          </label>
        ))}
      </div>
    </fieldset>
  )
}

function Vagas({ servico, prof, dia, atual, aoMudar }: {
  servico: number; prof: number; dia: string; atual: string; aoMudar: (v: string) => void
}) {
  const { dados, erro } = useConsulta<{ inicio: string }[]>(() =>
    supabase.rpc('horarios_livres', { p_servico_id: servico, p_profissional_id: prof, p_data: dia }))
  useEffect(() => {
    if (dados && atual && !dados.some((v) => v.inicio === atual)) aoMudar('')
  }, [dados])
  if (erro) return <p role="alert" className="erro">{erro}</p>
  if (!dados) return <p className="dica" role="status">Buscando horários…</p>
  if (!dados.length) return <p role="status">Nenhum horário livre neste dia. Tente outra data ou outro profissional.</p>
  const periodos = { Manhã: [0, 12], Tarde: [12, 18], Noite: [18, 24] }
  return Object.entries(periodos).map(([nome, [de, ate]]) => {
    const vagas = dados.filter((v) => { const h = Number(hora(v.inicio).slice(0, 2)); return h >= de && h < ate })
    return vagas.length > 0 && (
      <div key={nome} className="periodo" role="group" aria-label={nome}>
        <span>{nome}</span>
        <div className="vagas">
          {vagas.map((v) => (
            <label key={v.inicio} className="numero">
              <input type="radio" name="horario" checked={v.inicio === atual} onChange={() => aoMudar(v.inicio)} />
              {hora(v.inicio)}
            </label>
          ))}
        </div>
      </div>
    )
  })
}

function Confirmado({ c, servico, prof }: { c: Confirmacao; servico: string; prof: string }) {
  const titulo = useRef<HTMLHeadingElement>(null)
  useEffect(() => { titulo.current?.focus(); scrollTo(0, 0) }, [])
  return (
    <main className="folha">
      <h1 ref={titulo} tabIndex={-1}>Horário agendado</h1>
      <p>{servico} com {prof}, {diaPorExtenso(c.inicio)}, das {hora(c.inicio)} às {hora(c.fim)}.</p>
      <h2>Seu código</h2>
      <p className="codigo"><span className="marca">{formatarCodigo(c.codigo)}</span></p>
      <p><strong>Anote ou fotografe agora.</strong> Este código aparece só nesta tela e é necessário para cancelar.
        Se perder, fale com o estabelecimento.</p>
      <p className="rodape"><a href="#/cancelar">Consultar ou cancelar um agendamento</a></p>
    </main>
  )
}
