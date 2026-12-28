import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:5174', locale: 'pt-BR', screenshot: 'only-on-failure',
    launchOptions: { executablePath: process.env.CHROME_PATH }, // opcional: usa um Chrome já instalado
  },
  webServer: {
    // Versão compilada em pasta própria: não conflita com um `npm run dev` aberto.
    command: 'npx vite build --outDir node_modules/.e2e && npx vite preview --outDir node_modules/.e2e --port 5174 --strictPort',
    url: 'http://127.0.0.1:5174',
    gracefulShutdown: { signal: 'SIGTERM', timeout: 3000 }, // deixa o Vite soltar a trava do projeto
    // Sempre o Supabase local, mesmo que o .env aponte para produção.
    env: {
      VITE_SUPABASE_URL: 'http://127.0.0.1:54321',
      VITE_SUPABASE_KEY: 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH',
      VITE_NOME_ESTABELECIMENTO: 'Salão de Teste',
    },
  },
})
