import { createClient } from '@supabase/supabase-js'
import { useEffect, useState } from 'react'

export const supabase = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_KEY, {
  auth: { detectSessionInUrl: false },
})
export const ESTABELECIMENTO = import.meta.env.VITE_NOME_ESTABELECIMENTO || 'Agendamento'

type Erro = { code?: string; message: string }
type Resposta<T> = PromiseLike<{ data: T | null; error: Erro | null }>

// P0001 = mensagem escrita por nós no banco. Qualquer outro erro vira texto próprio, sem detalhe interno.
export function mensagem({ code, message }: Erro) {
  if (code === 'P0001') return message
  if (code === '23P01') return 'Este horário já foi ocupado por outro agendamento.'
  if (code === '23505') return 'Já existe um cadastro igual a este.'
  if (code?.startsWith('23') || code?.startsWith('22')) return 'Confira os dados preenchidos.'
  if (code === '42501' || code?.startsWith('PGRST3')) return 'Acesso negado. Saia e entre de novo.'
  return 'Não foi possível concluir. Confira sua conexão e tente de novo.'
}

// Os dados antigos continuam na tela até os novos chegarem; use key no componente para zerar.
export function useConsulta<T>(consultar: () => Resposta<T>) {
  const [estado, setEstado] = useState<{ dados: T | null; erro: string }>({ dados: null, erro: '' })
  const [versao, setVersao] = useState(0)
  useEffect(() => {
    let atual = true
    consultar().then(({ data, error }) => {
      if (atual) setEstado({ dados: data, erro: error ? mensagem(error) : '' })
    })
    return () => { atual = false }
  }, [versao])
  return { ...estado, recarregar: () => setVersao((v) => v + 1) }
}

// Uma gravação por vez: devolve true se deu certo e guarda a mensagem de erro se não deu.
export function useAcao() {
  const [erro, setErro] = useState('')
  const [ocupado, setOcupado] = useState(false)
  async function executar(acao: () => Resposta<unknown>) {
    setErro('')
    setOcupado(true)
    const { error } = await acao()
    setOcupado(false)
    if (error) setErro(mensagem(error))
    return !error
  }
  return { erro, ocupado, executar, limpar: () => setErro('') }
}

export const reais = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

const FUSO = 'America/Manaus'
export const hora = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { timeZone: FUSO, hour: '2-digit', minute: '2-digit' })
export const diaPorExtenso = (iso: string) =>
  new Date(iso).toLocaleDateString('pt-BR', { timeZone: FUSO, weekday: 'long', day: 'numeric', month: 'long' })
// AAAA-MM-DD no calendário de Manaus, `mais` dias à frente (Manaus não tem horário de verão).
export const dataManaus = (mais = 0) =>
  new Date(Date.now() + mais * 86_400_000).toLocaleDateString('en-CA', { timeZone: FUSO })
export const formatarCodigo = (c: string) => c.replace(/(.{4})(?=.)/g, '$1-')
