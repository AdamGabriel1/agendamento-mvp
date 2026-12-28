import type { Session } from '@supabase/supabase-js'
import { useEffect, useState, type FormEvent } from 'react'
import { ESTABELECIMENTO, supabase, useConsulta } from '../lib'
import { Agenda } from './Agenda'
import { Profissionais } from './Profissionais'
import { Servicos } from './Servicos'

const TELAS = [
  { rota: '#/painel', nome: 'Agenda', Tela: Agenda },
  { rota: '#/painel/servicos', nome: 'Serviços', Tela: Servicos },
  { rota: '#/painel/profissionais', nome: 'Profissionais', Tela: Profissionais },
]

export function Painel({ rota }: { rota: string }) {
  const [sessao, setSessao] = useState<Session | null | undefined>()
  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((_evento, s) => setSessao(s))
    return () => data.subscription.unsubscribe()
  }, [])
  if (sessao === undefined) return null
  return sessao ? <Equipe key={sessao.user.id} rota={rota} /> : <Login />
}

function Login() {
  const [erro, setErro] = useState('')
  const [ocupado, setOcupado] = useState(false)
  async function entrar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    setOcupado(true)
    const { error } = await supabase.auth.signInWithPassword({
      email: String(f.get('email')), password: String(f.get('senha')),
    })
    setOcupado(false)
    if (error) {
      setErro(error.code === 'invalid_credentials'
        ? 'E-mail ou senha incorretos.' : 'Não foi possível entrar. Tente de novo em instantes.')
    }
  }
  return (
    <main className="folha estreita">
      <h1>Painel da equipe</h1>
      <form onSubmit={entrar} className="pilha">
        <label>E-mail<input name="email" type="email" autoComplete="username" required /></label>
        <label>Senha<input name="senha" type="password" autoComplete="current-password" required /></label>
        {erro && <p role="alert" className="erro">{erro}</p>}
        <button className="principal" disabled={ocupado}>Entrar</button>
      </form>
    </main>
  )
}

function Equipe({ rota }: { rota: string }) {
  const acesso = useConsulta<boolean>(() => supabase.rpc('eh_equipe'))
  const sair = <button onClick={() => supabase.auth.signOut({ scope: 'local' })}>Sair</button>
  if (acesso.erro) return <main className="folha estreita"><p role="alert" className="erro">{acesso.erro}</p>{sair}</main>
  if (acesso.dados === null) return null
  if (!acesso.dados) {
    return (
      <main className="folha estreita pilha">
        <h1>Login sem acesso</h1>
        <p>Este login não está vinculado a um profissional ativo. Peça a alguém da equipe para fazer o vínculo.</p>
        {sair}
      </main>
    )
  }
  const { Tela, rota: atual } = TELAS.find((t) => t.rota === rota) ?? TELAS[0]
  return (
    <>
      <header className="barra">
        <strong>{ESTABELECIMENTO}</strong>
        <nav aria-label="Painel">
          {TELAS.map((t) => (
            <a key={t.rota} href={t.rota} aria-current={t.rota === atual ? 'page' : undefined}>{t.nome}</a>
          ))}
        </nav>
        {sair}
      </header>
      <main className="folha larga"><Tela /></main>
    </>
  )
}
