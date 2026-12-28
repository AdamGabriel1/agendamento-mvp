import { execSync } from 'node:child_process'
import { expect, test, type Page } from '@playwright/test'
import { createClient } from '@supabase/supabase-js'
import pg from 'pg'

// Usa o Supabase local real (Auth, API e banco). Cria dados com sufixo próprio e os apaga no fim.
const URL_API = 'http://127.0.0.1:54321'
const CHAVE_PUBLICA = 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH'
const id = Date.now().toString(36)
const N = { servico: `Corte ${id}`, chefe: `Chefe ${id}`, prof: `Ana ${id}` }
const LOGIN = { email: `chefe-${id}@teste.com`, senha: `Senha-${id}` }
const SEM_VINCULO = { email: `solto-${id}@teste.com`, senha: `Senha-${id}` }

const db = new pg.Pool({ connectionString: 'postgres://postgres:postgres@127.0.0.1:54322/postgres' })
const anonimo = () => createClient(URL_API, CHAVE_PUBLICA, { auth: { persistSession: false } })
const usuarios: string[] = []
let dia: string // daqui a 7 dias, no calendário de Manaus

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  const { SECRET_KEY } = JSON.parse(execSync('npx supabase status -o json', { stdio: ['ignore', 'pipe', 'ignore'] }).toString())
  const admin = createClient(URL_API, SECRET_KEY, { auth: { persistSession: false } })
  for (const u of [LOGIN, SEM_VINCULO]) {
    const { data, error } = await admin.auth.admin.createUser({ email: u.email, password: u.senha, email_confirm: true })
    if (error) throw error
    usuarios.push(data.user.id)
  }
  // Mesmo comando do README para o primeiro profissional.
  await db.query('insert into profissionais (nome, user_id) select $1, id from auth.users where email = $2', [N.chefe, LOGIN.email])
  dia = (await db.query(`select ((now() at time zone 'America/Manaus')::date + 7)::text d`)).rows[0].d
})

test.afterAll(async () => {
  await db.query('delete from agendamentos where servico_id in (select id from servicos where nome like $1)', [`%${id}`])
  await db.query('delete from horarios_trabalho where profissional_id in (select id from profissionais where nome like $1)', [`%${id}`])
  await db.query('delete from profissionais where nome like $1', [`%${id}`])
  await db.query('delete from servicos where nome like $1', [`%${id}`])
  await db.query('delete from auth.users where id = any($1)', [usuarios])
  await db.end()
})

async function entrar(page: Page, u = LOGIN) {
  await page.goto('/#/painel')
  await page.getByLabel('E-mail').fill(u.email)
  await page.getByLabel('Senha').fill(u.senha)
  await page.getByRole('button', { name: 'Entrar' }).click()
}
async function preencher(page: Page, horario: string, nome: string) {
  await page.goto('/')
  await page.getByRole('radio', { name: N.servico }).check()
  await page.getByRole('radio', { name: N.prof }).check()
  await page.getByLabel('Data').fill(dia)
  await page.getByRole('radio', { name: horario }).check()
  await page.getByLabel('Nome').fill(nome)
  await page.getByLabel('Telefone').fill('(92) 99999-0000')
}
const botaoAgendar = (page: Page) => page.getByRole('button', { name: /^Agendar / })
async function abrirAgenda(page: Page) {
  await page.getByRole('link', { name: 'Agenda' }).click()
  await page.getByLabel('Ir para').fill(dia)
}
const linha = (page: Page, cliente: string) => page.getByRole('listitem').filter({ hasText: cliente })
const ids = async () => (await db.query(
  `select (select id from servicos where nome = $1) servico, (select id from profissionais where nome = $2) prof`,
  [N.servico, N.prof])).rows[0]

test('login: senha errada e login sem vínculo não entram', async ({ page }) => {
  await entrar(page, { ...LOGIN, senha: 'errada-123' })
  await expect(page.getByRole('alert')).toHaveText('E-mail ou senha incorretos.')
  await entrar(page, SEM_VINCULO)
  await expect(page.getByRole('heading', { name: 'Login sem acesso' })).toBeVisible()
})

test('cadastro público de usuário está fechado', async () => {
  const { error } = await anonimo().auth.signUp({ email: `intruso-${id}@teste.com`, password: 'Senha-12345' })
  expect(error?.code).toBe('signup_disabled')
})

test('profissional cadastra serviço, colega e horários com almoço', async ({ page }) => {
  await entrar(page)
  await page.getByRole('link', { name: 'Serviços' }).click()
  await expect(page.getByRole('heading', { name: 'Serviços' })).toBeVisible()
  await page.getByLabel('Nome').fill(N.servico)
  await page.getByLabel('Preço').fill('35.5')
  await page.getByRole('button', { name: 'Adicionar serviço' }).click()
  await expect(linha(page, N.servico)).toContainText('30 min, R$ 35,50')

  await page.getByRole('link', { name: 'Profissionais' }).click()
  await expect(page.getByRole('heading', { name: 'Profissionais' })).toBeVisible()
  await page.getByLabel('Nome', { exact: true }).first().fill(N.prof)
  await page.getByRole('button', { name: 'Adicionar profissional' }).click()
  const ficha = page.getByRole('listitem').filter({ hasText: N.prof })
  await ficha.locator('summary').click()
  const semana = new Date(`${dia}T12:00Z`).getUTCDay()
  for (const [i, f] of [['08:00', '12:00'], ['13:00', '18:00']]) {
    await ficha.getByLabel('Dia').selectOption(String(semana))
    await ficha.getByLabel('Início').fill(i)
    await ficha.getByLabel('Fim').fill(f)
    await ficha.getByRole('button', { name: 'Adicionar horário' }).click()
    await expect(ficha.getByText(`${i} às ${f}`)).toBeVisible()
  }

  const chefe = page.getByRole('listitem').filter({ hasText: N.chefe })
  await chefe.locator('summary').click()
  await chefe.getByRole('button', { name: 'Desativar profissional' }).click()
  await expect(chefe.getByRole('alert')).toContainText('não pode desativar o próprio cadastro')
})

test.describe('navegador em outro fuso', () => {
  test.use({ timezoneId: 'Asia/Tokyo' })
  test('cliente agenda, recebe código, consulta e cancela', async ({ page }) => {
    await preencher(page, '08:00', 'Maria Cliente')
    await expect(page.getByRole('radio', { name: '11:30' })).toBeVisible()
    for (const h of ['11:45', '12:00', '12:30']) await expect(page.getByRole('radio', { name: h })).toHaveCount(0)
    await botaoAgendar(page).click()
    await expect(page.getByRole('heading', { name: 'Horário agendado' })).toBeVisible()
    await expect(page.getByText('das 08:00 às 08:30')).toBeVisible()
    const codigo = await page.locator('.codigo').innerText()
    expect(codigo).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/)

    await page.getByRole('link', { name: 'Consultar ou cancelar' }).click()
    await page.getByLabel('Código').fill('0000-0000-0000')
    await page.getByRole('button', { name: 'Consultar' }).click()
    await expect(page.getByRole('alert')).toContainText('Código não encontrado')
    await page.getByLabel('Código').fill(codigo.toLowerCase())
    await page.getByRole('button', { name: 'Consultar' }).click()
    await page.getByRole('button', { name: 'Cancelar agendamento' }).click()
    await expect(page.getByText('Situação: cancelado')).toBeVisible()
    await preencher(page, '08:00', 'Outra pessoa') // a vaga voltou
  })
})

test('cancelamento fora da antecedência é recusado com mensagem clara', async ({ page }) => {
  const { servico, prof } = await ids()
  const { rows: [a] } = await db.query(`insert into agendamentos (servico_id, profissional_id, inicio, fim, cliente_nome, cliente_telefone)
    values ($1, $2, now() + interval '119 min', now() + interval '149 min', 'Em cima da hora', '92999990000')
    returning codigo_confirmacao cod`, [servico, prof])
  await page.goto('/#/cancelar')
  await page.getByLabel('Código').fill(a.cod)
  await page.getByRole('button', { name: 'Consultar' }).click()
  await page.getByRole('button', { name: 'Cancelar agendamento' }).click()
  await expect(page.getByRole('alert')).toHaveText('O cancelamento exige 2 horas de antecedência. Fale com o estabelecimento.')
  await expect(page.getByText('Situação: agendado')).toBeVisible()
})

test('agendamento do cliente aparece na agenda e muda de status', async ({ page, browser }) => {
  const cliente = await browser.newPage()
  await preencher(cliente, '09:00', 'João Cliente')
  await botaoAgendar(cliente).click()
  await expect(cliente.getByRole('heading', { name: 'Horário agendado' })).toBeVisible()

  await entrar(page)
  await abrirAgenda(page)
  const joao = linha(page, 'João Cliente')
  await expect(joao).toContainText('09:00')
  await expect(joao).toContainText(`${N.servico} com ${N.prof}`)
  await joao.getByRole('button', { name: 'Realizado' }).click()
  await expect(joao.locator('.situacao')).toHaveText('realizado')
  await joao.getByRole('button', { name: 'Desfazer' }).click()
  await joao.getByRole('button', { name: 'Faltou' }).click()
  await expect(joao.locator('.situacao')).toHaveText('faltou')
  await joao.getByRole('button', { name: 'Desfazer' }).click()
  await joao.getByRole('button', { name: 'Cancelar' }).click()
  await expect(joao.locator('.situacao')).toHaveText('cancelado')

  // Outro cliente ocupa a vaga; reativar é recusado.
  await preencher(cliente, '09:00', 'Pedro Cliente')
  await botaoAgendar(cliente).click()
  await expect(cliente.getByRole('heading', { name: 'Horário agendado' })).toBeVisible()
  await joao.getByRole('button', { name: 'Reativar' }).click()
  await expect(page.getByRole('alert')).toHaveText('Este horário já foi ocupado por outro agendamento.')
  await expect(joao.locator('.situacao')).toHaveText('cancelado')
  await expect(linha(page, 'Pedro Cliente')).toBeVisible()
  await cliente.close()
})

test('dois clientes confirmam o mesmo horário ao mesmo tempo: só um consegue', async ({ browser }) => {
  const [a, b] = [await browser.newPage(), await browser.newPage()]
  await Promise.all([preencher(a, '10:00', 'Rival A'), preencher(b, '10:00', 'Rival B')])
  await Promise.all([botaoAgendar(a).click(), botaoAgendar(b).click()])
  const fim = (p: Page) => p.getByRole('heading', { name: 'Horário agendado' }).or(p.getByRole('alert'))
  await Promise.all([expect(fim(a)).toBeVisible(), expect(fim(b)).toBeVisible()])
  const perdeu = await a.getByRole('alert').count() ? a : b
  const ganhou = perdeu === a ? b : a
  await expect(ganhou.locator('.codigo')).toBeVisible()
  await expect(perdeu.getByRole('alert')).toHaveText('Este horário não está disponível. Escolha outro.')
  await expect(perdeu.getByRole('radio', { name: '10:15' })).toHaveCount(0)
  await expect(perdeu.getByRole('radio', { name: '10:30' })).toBeVisible()
  await expect(perdeu.getByLabel('Nome')).toHaveValue(/Rival/) // não precisa digitar tudo de novo
  const { rows } = await db.query(`select 1 from agendamentos where cliente_nome like 'Rival%' and servico_id = $1`, [(await ids()).servico])
  expect(rows).toHaveLength(1)
  await a.close()
  await b.close()
})

test('API pública: 20 pedidos simultâneos geram uma reserva e nada pode ser listado', async () => {
  const { servico, prof } = await ids()
  const api = anonimo()
  const r = await Promise.all(Array.from({ length: 20 }, (_, i) => api.rpc('agendar', {
    p_servico_id: servico, p_profissional_id: prof, p_inicio: `${dia}T15:00-04:00`, p_nome: `API ${i}`, p_telefone: '92999990000',
  })))
  expect(r.filter((x) => !x.error)).toHaveLength(1)
  for (const x of r) {
    if (x.error) expect(x.error).toMatchObject({ code: 'P0001', message: 'Este horário não está disponível. Escolha outro.', details: null })
  }
  for (const t of ['agendamentos', 'profissionais', 'servicos', 'horarios_trabalho', 'configuracoes']) {
    const { data, error } = await api.from(t).select()
    expect(data, t).toBeNull()
    expect(error?.code, t).toBe('42501')
  }
})
