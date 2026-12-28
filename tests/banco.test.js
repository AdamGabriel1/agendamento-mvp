import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import pg from 'pg'

// Cria um banco descartável no servidor de DATABASE_URL e o apaga no fim.
const url = process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres'
const banco = `agendamento_teste_${process.pid}`
const urlTeste = Object.assign(new URL(url), { pathname: `/${banco}` }).href
const raiz = new URL('..', import.meta.url)
const TABELAS = ['servicos', 'profissionais', 'horarios_trabalho', 'agendamentos', 'configuracoes']
const INDISPONIVEL = /não está disponível/

let db, servico, longo, ana, bia, data, userAna, userSemVinculo

async function admin(sql) {
  const c = new pg.Client(url)
  await c.connect()
  try { await c.query(sql) } finally { await c.end() }
}

// Executa fn como anon ou como um usuário logado; desfaz tudo no fim, salvo se gravar = true.
async function como(papel, fn, { user = '', gravar = false } = {}) {
  const c = await db.connect()
  try {
    await c.query('begin')
    await c.query(`set local role ${papel}`)
    await c.query(`select set_config('request.jwt.claim.sub', $1, true)`, [user])
    const r = await fn((sql, p) => c.query(sql, p).then((x) => x.rows))
    await c.query(gravar ? 'commit' : 'rollback')
    return r
  } catch (e) {
    await c.query('rollback')
    throw e
  } finally {
    c.release()
  }
}

const as = (hora, dia = data) => `${dia}T${hora}:00-04:00` // hora de Manaus
const agendar = (inicio, o = {}) =>
  como('anon', async (q) => (await q('select * from agendar($1,$2,$3,$4,$5,$6)', [
    o.servico ?? servico, o.prof ?? ana, inicio, o.nome ?? 'Cliente', o.tel ?? '(92) 99999-0000', o.email ?? null,
  ]))[0], { gravar: true })
const livres = (dia = data, prof = ana, serv = servico) =>
  como('anon', async (q) => (await q(
    `select to_char(inicio at time zone 'America/Manaus', 'HH24:MI') h from horarios_livres($1,$2,$3)`,
    [serv, prof, dia])).map((r) => r.h))
const inserir = (c, ini, fim, prof = ana, status = 'agendado') =>
  c.query(`insert into agendamentos (servico_id, profissional_id, inicio, fim, cliente_nome, cliente_telefone, status)
    values ($1,$2,$3,$4,'Direto','92999990000',$5) returning id`, [servico, prof, ini, fim, status])

before(async () => {
  await admin(`create database ${banco}`)
  db = new pg.Pool({ connectionString: urlTeste, max: 30 })
  await db.query(readFileSync(new URL('tests/supabase_local.sql', raiz), 'utf8'))
  const pasta = new URL('supabase/migrations/', raiz)
  for (const f of readdirSync(pasta).sort()) await db.query(readFileSync(new URL(f, pasta), 'utf8'))

  const um = async (sql, p) => Object.values((await db.query(sql, p)).rows[0])[0]
  data = await um(`select ((now() at time zone 'America/Manaus')::date + 7)::text`)
  userAna = await um(`insert into auth.users default values returning id`)
  userSemVinculo = await um(`insert into auth.users default values returning id`)
  servico = await um(`insert into servicos (nome, duracao_min) values ('Corte', 30) returning id`)
  longo = await um(`insert into servicos (nome, duracao_min) values ('Coloração', 60) returning id`)
  ana = await um(`insert into profissionais (nome, user_id) values ('Ana', $1) returning id`, [userAna])
  bia = await um(`insert into profissionais (nome) values ('Bia') returning id`)
  // Dois períodos (almoço das 12h às 13h), só no dia da semana de `data`.
  await db.query(`insert into horarios_trabalho (profissional_id, dia_semana, hora_inicio, hora_fim)
    select p, extract(dow from $1::date), i, f from unnest($2::bigint[]) p,
      (values (time '08:00', time '12:00'), ('13:00', '18:00')) v(i, f)`, [data, [ana, bia]])
})

after(async () => {
  await db?.end()
  await admin(`drop database if exists ${banco}`)
})

// ------------------------------------------------------------- acesso anônimo

test('anônimo não lê nem altera nenhuma tabela', async () => {
  await agendar(as('08:00'), { nome: 'Vítima' })
  for (const t of TABELAS) {
    for (const sql of [`select * from ${t}`, `insert into ${t} default values`, `delete from ${t}`]) {
      await assert.rejects(como('anon', (q) => q(sql)), { code: '42501' }, sql)
    }
  }
  await assert.rejects(como('anon', (q) => q(`update agendamentos set status = 'cancelado'`)), { code: '42501' })
})

test('segunda barreira: mesmo com GRANT por engano, o RLS esconde todas as linhas do anônimo', async () => {
  const c = await db.connect()
  try {
    await c.query('begin')
    for (const t of TABELAS) {
      assert.ok((await c.query(`select count(*)::int n from ${t}`)).rows[0].n > 0, `${t} deveria ter dados`)
      await c.query(`grant select on ${t} to anon`)
    }
    await c.query('set local role anon')
    for (const t of TABELAS) assert.equal((await c.query(`select * from ${t}`)).rowCount, 0, t)
  } finally {
    await c.query('rollback')
    c.release()
  }
})

test('anônimo consulta só o próprio agendamento, pelo código', async () => {
  const meu = await agendar(as('08:30'), { nome: 'Eu' })
  assert.match(meu.codigo, /^[0-9A-F]{12}$/)
  const ver = (cod) => como('anon', (q) => q('select * from consultar_agendamento($1)', [cod]))
  const [r] = await ver(meu.codigo)
  assert.deepEqual([r.servico, r.profissional, r.status], ['Corte', 'Ana', 'agendado'])
  assert.equal((await ver(meu.codigo.toLowerCase().replace(/(.{4})(?=.)/g, '$1-'))).length, 1)
  for (const cod of ['000000000000', '', '%', meu.codigo.slice(0, 11), null]) {
    assert.equal((await ver(cod)).length, 0, String(cod))
  }
})

test('funções públicas não expõem dados de clientes nem user_id', async () => {
  await como('anon', async (q) => {
    assert.deepEqual(Object.keys((await q('select * from listar_profissionais()'))[0]), ['id', 'nome'])
    assert.deepEqual(Object.keys((await q('select * from horarios_livres($1,$2,$3)', [servico, ana, data]))[0]), ['inicio'])
  })
})

// ------------------------------------------------------------- equipe

test('login sem vínculo com profissional ativo não vê nem grava nada', async () => {
  const semAcesso = async (user) => como('authenticated', async (q) => {
    for (const t of TABELAS) assert.equal((await q(`select * from ${t}`)).length, 0, t)
    assert.equal((await q(`update agendamentos set status = 'cancelado' returning id`)).length, 0)
    await assert.rejects(q(`insert into profissionais (nome, user_id) values ('Invasor', $1)`, [user]), { code: '42501' })
  }, { user })
  await semAcesso(userSemVinculo)
  await db.query('update profissionais set ativo = false where id = $1', [ana])
  try { await semAcesso(userAna) } finally {
    await db.query('update profissionais set ativo = true where id = $1', [ana])
  }
})

test('profissional ativo vê todas as agendas, gerencia cadastros e muda só o status', async () => {
  await agendar(as('09:00'), { prof: bia })
  const eq = (fn) => como('authenticated', fn, { user: userAna })
  await eq(async (q) => {
    assert.ok((await q('select * from agendamentos where profissional_id = $1', [bia])).length > 0)
    assert.ok((await q(`update agendamentos set status = 'realizado' returning id`)).length > 0)
    await q(`insert into servicos (nome, duracao_min, preco) values ('Barba', 20, 25)`)
    await q('update configuracoes set antecedencia_cancelamento_min = 60')
  })
  for (const sql of ['update agendamentos set inicio = now()', 'delete from agendamentos', 'delete from servicos',
    'delete from profissionais']) await assert.rejects(eq((q) => q(sql)), { code: '42501' }, sql)
})

// ------------------------------------------------------------- regras de horário

test('horários livres respeitam expediente, almoço, duração e ocupação', async () => {
  const h = await livres(data, bia, longo)
  assert.ok(!h.includes('09:00') && !h.includes('08:15'), 'ocupado das 9h às 9h30')
  assert.ok(h.includes('08:00') && h.includes('09:30'), 'encostar no ocupado é permitido')
  assert.ok(h.includes('11:00') && !h.includes('11:15') && !h.includes('12:00') && h.includes('13:00'))
  assert.equal(h.at(-1), '17:00')
})

test('recusa fora do expediente, fora da grade, no passado e além de 60 dias', async () => {
  for (const hora of ['07:45', '11:45', '12:00', '17:45', '10:07']) {
    await assert.rejects(agendar(as(hora)), INDISPONIVEL, hora)
  }
  const dia = async (n) => (await db.query(`select ($1::date + $2::int)::text d`, [data, n])).rows[0].d
  await assert.rejects(agendar(as('10:00', await dia(1))), INDISPONIVEL, 'dia sem expediente')
  await assert.rejects(agendar(as('10:00', await dia(-14))), INDISPONIVEL, 'passado')
  assert.ok((await livres(await dia(49))).length > 0, '56 dias')
  assert.equal((await livres(await dia(56))).length, 0, '63 dias')
  await assert.rejects(agendar('infinity'), INDISPONIVEL)
  await assert.rejects(agendar(null), INDISPONIVEL)
})

test('no próprio dia só oferece horários que ainda não passaram', async () => {
  const c = await db.connect()
  try {
    await c.query('begin')
    const { rows: [{ hoje }] } = await c.query(`select (now() at time zone 'America/Manaus')::date::text hoje`)
    await c.query(`insert into horarios_trabalho (profissional_id, dia_semana, hora_inicio, hora_fim)
      values ($1, extract(dow from $2::date), '00:00', '24:00') on conflict do nothing`, [bia, hoje])
    const { rows: [r] } = await c.query(
      `select count(*) filter (where inicio <= now())::int passados from horarios_livres($1,$2,$3)`,
      [servico, bia, hoje])
    assert.equal(r.passados, 0)
  } finally {
    await c.query('rollback')
    c.release()
  }
})

test('serviço ou profissional inativo não pode ser agendado', async () => {
  for (const [t, id] of [['servicos', servico], ['profissionais', ana]]) {
    await db.query(`update ${t} set ativo = false where id = $1`, [id])
    try { await assert.rejects(agendar(as('10:00')), INDISPONIVEL, t) } finally {
      await db.query(`update ${t} set ativo = true where id = $1`, [id])
    }
  }
})

test('dados inválidos do cliente são recusados com mensagem clara', async () => {
  for (const o of [{ nome: ' ' }, { tel: '123' }, { email: 'sem-arroba' }]) {
    await assert.rejects(agendar(as('10:00'), o), /Confira os dados/)
  }
})

// ------------------------------------------------------------- sobreposição

test('constraint barra sobreposição parcial e aceita vizinhos, outro profissional e cancelado', async () => {
  const { rows: [{ id }] } = await inserir(db, as('14:00'), as('15:00'))
  for (const [i, f] of [['14:00', '15:00'], ['13:30', '14:15'], ['14:45', '15:30'], ['14:15', '14:30'], ['13:30', '15:30']]) {
    await assert.rejects(inserir(db, as(i), as(f)), { code: '23P01' }, `${i}-${f}`)
  }
  await inserir(db, as('13:30'), as('14:00'))
  await inserir(db, as('15:00'), as('15:30'))
  await inserir(db, as('14:00'), as('15:00'), bia)
  for (const s of ['realizado', 'faltou']) {
    await db.query('update agendamentos set status = $2 where id = $1', [id, s])
    await assert.rejects(inserir(db, as('14:00'), as('15:00')), { code: '23P01' }, s)
  }
  await db.query(`update agendamentos set status = 'cancelado' where id = $1`, [id])
  await inserir(db, as('14:00'), as('15:00'))
  await assert.rejects(db.query(`update agendamentos set status = 'agendado' where id = $1`, [id]), { code: '23P01' },
    'reativar cancelado sobre horário já tomado')
})

test('constraint sozinha segura duas transações abertas ao mesmo tempo', async () => {
  const a = await db.connect(), b = await db.connect()
  try {
    await a.query('begin')
    await b.query('begin')
    await inserir(a, as('16:00'), as('16:30')) // ainda sem commit
    const segundo = inserir(b, as('16:15'), as('16:45')).then(() => 'gravou', (e) => e.code)
    const espera = await Promise.race([segundo, new Promise((r) => setTimeout(r, 300, 'esperando'))])
    assert.equal(espera, 'esperando')
    await a.query('commit')
    assert.equal(await segundo, '23P01')
  } finally {
    await a.query('rollback'); await b.query('rollback')
    a.release(); b.release()
  }
})

test('20 clientes disputando o mesmo horário: um consegue, 19 recebem mensagem clara', async () => {
  for (const hora of ['10:00', '10:30', '11:00', '17:00', '17:30']) {
    const r = await Promise.allSettled(Array.from({ length: 20 }, () => agendar(as(hora))))
    assert.equal(r.filter((x) => x.status === 'fulfilled').length, 1, hora)
    for (const x of r) if (x.status === 'rejected') assert.match(x.reason.message, INDISPONIVEL)
  }
})

test('pedidos para o mesmo profissional são enfileirados (evita deadlock na constraint)', async () => {
  const a = await db.connect()
  try {
    await a.query('begin')
    await a.query('select agendar($1,$2,$3,$4,$5)', [servico, bia, as('08:00'), 'Primeiro', '92999990000'])
    const segundo = agendar(as('16:00'), { prof: bia }).then(() => 'gravou')
    assert.equal(await Promise.race([segundo, new Promise((r) => setTimeout(r, 300, 'na fila'))]), 'na fila')
    await a.query('commit')
    assert.equal(await segundo, 'gravou')
  } finally {
    await a.query('rollback')
    a.release()
  }
})
