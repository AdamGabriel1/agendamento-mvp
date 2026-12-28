import '@fontsource-variable/atkinson-hyperlegible-next'
import './estilo.css'
import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Painel } from './painel/Painel'

// Rotas no hash: funcionam em qualquer hospedagem estática, sem regra de redirecionamento.
function App() {
  const [rota, setRota] = useState(location.hash)
  useEffect(() => {
    const mudar = () => setRota(location.hash)
    addEventListener('hashchange', mudar)
    return () => removeEventListener('hashchange', mudar)
  }, [])
  if (rota.startsWith('#/painel')) return <Painel rota={rota} />
  return <main className="folha"><h1>Agendamento em breve</h1></main>
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
