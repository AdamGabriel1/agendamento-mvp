import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import pg from 'pg'

// Cria um banco descartável no servidor de DATABASE_URL e o apaga no fim.
const url = process.env.DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:54322/postgres'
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

// ------------------------------------------------------------- etapa 2: painel

const equipe = (fn, o) => como('authenticated', fn, { user: userAna, ...o })

test('equipe cadastra, edita e desativa; cadastros inválidos são recusados pelo banco', async () => {
  await equipe(async (q) => {
    const [s] = await q(`insert into servicos (nome, duracao_min) values ('Escova', 45) returning id`)
    await q(`update servicos set nome = 'Escova longa', preco = 80 where id = $1`, [s.id])
    await q('update servicos set ativo = false where id = $1', [s.id])
    assert.ok(!(await q('select nome from listar_servicos()')).some((x) => x.nome.startsWith('Escova')))
    assert.equal((await q('select 1 from servicos where id = $1', [s.id])).length, 1, 'desativado continua no banco')
    const [p] = await q(`insert into profissionais (nome) values ('Caio') returning id`)
    const [h] = await q(`insert into horarios_trabalho (profissional_id, dia_semana, hora_inicio, hora_fim)
      values ($1, 1, '08:00', '12:00') returning id`, [p.id])
    assert.equal((await q('delete from horarios_trabalho where id = $1 returning id', [h.id])).length, 1)
  })
  for (const sql of [
    `insert into servicos (nome, duracao_min) values ('  ', 30)`,
    `insert into servicos (nome, duracao_min) values ('X', 0)`,
    `insert into servicos (nome, duracao_min, preco) values ('X', 30, -1)`,
    `insert into profissionais (nome) values ('')`,
    `insert into horarios_trabalho (profissional_id, dia_semana, hora_inicio, hora_fim) values (${ana}, 7, '08:00', '12:00')`,
    `insert into horarios_trabalho (profissional_id, dia_semana, hora_inicio, hora_fim) values (${ana}, 1, '12:00', '08:00')`,
  ]) await assert.rejects(equipe((q) => q(sql)), { code: '23514' }, sql)
})

test('anônimo e login sem vínculo não gravam em nenhum cadastro', async () => {
  const escritas = [
    `insert into servicos (nome, duracao_min) values ('X', 30)`,
    `insert into profissionais (nome) values ('X')`,
    `insert into horarios_trabalho (profissional_id, dia_semana, hora_inicio, hora_fim) values (${ana}, 1, '08:00', '12:00')`,
  ]
  for (const sql of escritas) {
    await assert.rejects(como('anon', (q) => q(sql)), { code: '42501' }, sql)
    await assert.rejects(como('authenticated', (q) => q(sql), { user: userSemVinculo }), { code: '42501' }, sql)
  }
  for (const sql of [`update servicos set nome = 'X' returning id`, `update profissionais set nome = 'X' returning id`,
    'delete from horarios_trabalho returning id']) {
    assert.equal((await como('authenticated', (q) => q(sql), { user: userSemVinculo })).length, 0, sql)
  }
})

test('vincular login: só a equipe, por e-mail, sem repetir login', async () => {
  await db.query(`update auth.users set email = 'ana@teste.com' where id = $1`, [userAna])
  await db.query(`update auth.users set email = 'novo@teste.com' where id = $1`, [userSemVinculo])
  const vincular = (prof, email) => (q) => q('select vincular_login($1, $2)', [prof, email])
  await assert.rejects(como('anon', vincular(bia, 'novo@teste.com')), { code: '42501' })
  await assert.rejects(como('authenticated', vincular(bia, 'novo@teste.com'), { user: userSemVinculo }), /Apenas a equipe/)
  await assert.rejects(equipe(vincular(bia, 'ninguem@teste.com')), /Nenhum login/)
  await assert.rejects(equipe(vincular(bia, 'ana@teste.com')), /já está vinculado/)
  await assert.rejects(equipe(vincular(-1, 'novo@teste.com')), /não encontrado/)
  await equipe(async (q) => {
    await vincular(bia, ' Novo@Teste.com ')(q)
    await q(`select set_config('request.jwt.claim.sub', $1, true)`, [userSemVinculo])
    assert.equal((await q('select eh_equipe() ok'))[0].ok, true, 'login vinculado passa a ter acesso')
    await q(`select set_config('request.jwt.claim.sub', $1, true)`, [userAna])
    await vincular(bia, '')(q)
    assert.equal((await q('select user_id from profissionais where id = $1', [bia]))[0].user_id, null)
  })
})

test('ninguém tira o próprio acesso, mas pode editar o próprio nome e desativar outro', async () => {
  const proprio = /não pode desativar o próprio/
  await assert.rejects(equipe((q) => q('update profissionais set ativo = false where id = $1', [ana])), proprio)
  await assert.rejects(equipe((q) => q('select vincular_login($1, null)', [ana])), proprio)
  await equipe(async (q) => {
    await q(`update profissionais set nome = 'Ana Lima' where id = $1`, [ana])
    await q('update profissionais set ativo = false where id = $1', [bia])
    assert.deepEqual((await q('select nome from listar_profissionais()')).map((p) => p.nome), ['Ana Lima'])
  })
})

// ------------------------------------------------------------- etapa 3: página pública

// Cria serviço, profissional e expediente só para o teste e desfaz tudo no fim.
async function cenario({ duracao = 30, periodos, dia = data }, fn) {
  const c = await db.connect()
  try {
    await c.query('begin')
    const q = (sql, p) => c.query(sql, p).then((r) => r.rows)
    const [{ id: s }] = await q(`insert into servicos (nome, duracao_min) values ('Teste', $1) returning id`, [duracao])
    const [{ id: p }] = await q(`insert into profissionais (nome) values ('Teste') returning id`)
    for (const [i, f] of periodos) {
      await q(`insert into horarios_trabalho (profissional_id, dia_semana, hora_inicio, hora_fim)
        values ($1, extract(dow from $2::date), $3, $4)`, [p, dia, i, f])
    }
    await c.query('set local role anon')
    return await fn(q, s, p)
  } finally {
    await c.query('rollback')
    c.release()
  }
}
const emUtc = (rows) => rows.map((r) => r.inicio.toISOString().slice(0, 16))

test('horários livres: grade de 15 min e almoço que nenhum serviço atravessa', async () => {
  const periodos = [['08:00', '12:00'], ['13:00', '15:00']]
  await cenario({ duracao: 90, periodos }, async (q, s, p) => {
    const h = (await q(`select to_char(inicio at time zone 'America/Manaus', 'HH24:MI') h
      from horarios_livres($1,$2,$3)`, [s, p, data])).map((r) => r.h)
    assert.deepEqual(h, ['08:00', '08:15', '08:30', '08:45', '09:00', '09:15', '09:30', '09:45', '10:00', '10:15',
      '10:30', '13:00', '13:15', '13:30'])
  })
  await cenario({ duracao: 300, periodos }, async (q, s, p) => {
    assert.equal((await q('select * from horarios_livres($1,$2,$3)', [s, p, data])).length, 0, 'maior que o período')
  })
})

test('horários livres: 8h é 8h em Manaus, seja qual for o fuso da conexão', async () => {
  await cenario({ periodos: [['08:00', '08:30'], ['23:30', '24:00']] }, async (q, s, p) => {
    const [{ amanha }] = await q('select ($1::date + 1)::text amanha', [data])
    for (const tz of ['UTC', 'America/Sao_Paulo', 'Asia/Tokyo']) {
      await q(`select set_config('timezone', $1, true)`, [tz])
      // 23h30 em Manaus já é 3h30 do dia seguinte em UTC e ainda pertence à data escolhida.
      assert.deepEqual(emUtc(await q('select * from horarios_livres($1,$2,$3)', [s, p, data])),
        [`${data}T12:00`, `${amanha}T03:30`], tz)
      assert.equal((await q('select * from horarios_livres($1,$2,$3)', [s, p, amanha])).length, 0, tz)
    }
    const [r] = await q(`select inicio, fim from agendar($1,$2,$3,'Cliente','92999990000')`, [s, p, `${amanha}T03:30Z`])
    assert.equal(r.fim - r.inicio, 30 * 60_000)
  })
})

test('horários livres: vale até exatamente 60 dias à frente', async () => {
  const { rows: [d] } = await db.query(`select (h + 60)::text d60, (h + 61)::text d61
    from (select (now() at time zone 'America/Manaus')::date h) x`)
  for (const [dia, n] of [[d.d60, 1], [d.d61, 0]]) {
    await cenario({ periodos: [['08:00', '08:30']], dia }, async (q, s, p) => {
      assert.equal((await q('select * from horarios_livres($1,$2,$3)', [s, p, dia])).length, n, dia)
    })
  }
})

test('agendar: telefone de 10 a 13 dígitos, e-mail opcional e duração congelada no agendamento', async () => {
  await cenario({ periodos: [['08:00', '12:00']] }, async (q, s, p) => {
    const tentar = async (tel, email = null) => {
      await q('savepoint x')
      try {
        return (await q('select * from agendar($1,$2,$3,$4,$5,$6)', [s, p, as('09:00'), 'Cliente', tel, email]))[0]
      } catch (e) {
        return e
      } finally {
        await q('rollback to x')
      }
    }
    for (const tel of ['929999000', '92999990000123', 'abc', '', null]) {
      const e = await tentar(tel)
      assert.match(e.message, /Confira os dados/, String(tel))
      assert.equal(e.detail, undefined, 'não vaza a linha recusada')
    }
    for (const tel of ['9233330000', '(92) 99999-0000', '+55 92 99999-0000']) assert.ok((await tentar(tel)).codigo, tel)
    assert.ok((await tentar('92999990000', '')).codigo, 'e-mail vazio')
    const r = await tentar('92999990000')
    assert.equal(r.codigo.length, 12)

    const [ag] = await q('select * from agendar($1,$2,$3,$4,$5)', [s, p, as('09:00'), 'Cliente', '92999990000'])
    await q('reset role')
    await q('update servicos set duracao_min = 120 where id = $1', [s])
    const [v] = await q('select * from consultar_agendamento($1)', [ag.codigo])
    assert.equal(v.fim - v.inicio, 30 * 60_000)
  })
})

// ------------------------------------------------------------- etapa 4: cancelamento

// now() fica congelado dentro da transação, então a fronteira é testada ao microssegundo.
async function cancelarFaltando(intervalo, { status = 'agendado', antecedencia = 120 } = {}) {
  const c = await db.connect()
  try {
    await c.query('begin')
    await c.query('update configuracoes set antecedencia_cancelamento_min = $1', [antecedencia])
    const { rows: [p] } = await c.query(`insert into profissionais (nome) values ('Teste') returning id`)
    const { rows: [a] } = await c.query(`insert into agendamentos
      (servico_id, profissional_id, inicio, fim, cliente_nome, cliente_telefone, status)
      values ($1, $2, now() + $3::interval, now() + $3::interval + interval '30 min', 'Cliente', '92999990000', $4)
      returning id, codigo_confirmacao cod`, [servico, p.id, intervalo, status])
    await c.query('set local role anon')
    await c.query('select cancelar_agendamento($1)', [a.cod])
    return (await c.query('select status from consultar_agendamento($1)', [a.cod])).rows[0].status
  } catch (e) {
    return e.message
  } finally {
    await c.query('rollback')
    c.release()
  }
}

test('cancelamento: fronteira da antecedência de 2 horas', async () => {
  assert.equal(await cancelarFaltando('2 hours 1 minute'), 'cancelado')
  assert.equal(await cancelarFaltando('2 hours'), 'cancelado', 'exatamente 2 horas ainda pode')
  const recusa = 'O cancelamento exige 2 horas de antecedência. Fale com o estabelecimento.'
  assert.equal(await cancelarFaltando('1 hour 59 minutes 59.999999 seconds'), recusa)
  assert.equal(await cancelarFaltando('1 hour 59 minutes'), recusa)
  assert.equal(await cancelarFaltando('1 minute'), recusa)
})

test('cancelamento: usa o valor de configuracoes', async () => {
  assert.equal(await cancelarFaltando('60 minutes', { antecedencia: 60 }), 'cancelado')
  assert.match(await cancelarFaltando('59 minutes', { antecedencia: 60 }), /exige 1 hora de/)
  assert.match(await cancelarFaltando('89 minutes', { antecedencia: 90 }), /exige 90 minutos de/)
  assert.equal(await cancelarFaltando('1 minute', { antecedencia: 0 }), 'cancelado')
  assert.match(await cancelarFaltando('-1 minute', { antecedencia: 0 }), /não pode mais ser cancelado/)
})

test('cancelamento: status que não permitem, código errado e efeito só no próprio agendamento', async () => {
  assert.match(await cancelarFaltando('1 day', { status: 'cancelado' }), /já foi cancelado/)
  for (const status of ['realizado', 'faltou']) {
    assert.match(await cancelarFaltando('1 day', { status }), /não pode mais ser cancelado/)
  }
  await como('anon', async (q) => {
    for (const cod of ['000000000000', '', '%', null]) {
      await q('savepoint x')
      await assert.rejects(q('select cancelar_agendamento($1)', [cod]), /Código não encontrado/)
      await q('rollback to x')
    }
    const novo = async (h) => (await q('select codigo from agendar($1,$2,$3,$4,$5)',
      [servico, bia, as(h), 'Cliente', '92999990000']))[0].codigo
    const [a, b] = [await novo('17:00'), await novo('17:30')]
    await q('select cancelar_agendamento($1)', [formatado(a)])
    const status = async (c) => (await q('select status from consultar_agendamento($1)', [c]))[0].status
    assert.deepEqual([await status(a), await status(b)], ['cancelado', 'agendado'])
    assert.ok(await novo('17:00'), 'a vaga cancelada volta a ficar livre')
  })
})
const formatado = (c) => c.toLowerCase().replace(/(.{4})(?=.)/g, '$1-')

// ------------------------------------------------------------- etapa 5: agenda

// Cria um agendamento com o status dado e devolve o resultado da mudança feita pela equipe.
async function transicao(de, para, { ocupar = false } = {}) {
  const c = await db.connect()
  try {
    await c.query('begin')
    const { rows: [p] } = await c.query(`insert into profissionais (nome) values ('Teste') returning id`)
    const { rows: [a] } = await inserir(c, as('10:00'), as('10:30'), p.id, de)
    if (ocupar) await inserir(c, as('10:15'), as('10:45'), p.id)
    await c.query('set local role authenticated')
    await c.query(`select set_config('request.jwt.claim.sub', $1, true)`, [userAna])
    return (await c.query('update agendamentos set status = $2 where id = $1 returning status', [a.id, para])).rows[0].status
  } catch (e) {
    return e.code
  } finally {
    await c.query('rollback')
    c.release()
  }
}

test('status: todas as transições permitidas e recusadas', async () => {
  const todos = ['agendado', 'realizado', 'faltou', 'cancelado']
  for (const de of todos) for (const para of todos) {
    const recusada = de === 'cancelado' && ['realizado', 'faltou'].includes(para)
    assert.equal(await transicao(de, para), recusada ? 'P0001' : para, `${de} -> ${para}`)
  }
  assert.equal(await transicao('agendado', 'inventado'), '23514')
})

test('reativar cancelado: aceito com a vaga livre, recusado se outro cliente a ocupou', async () => {
  assert.equal(await transicao('cancelado', 'agendado'), 'agendado')
  assert.equal(await transicao('cancelado', 'agendado', { ocupar: true }), '23P01')
})

test('profissional cancela sem antecedência; anônimo não muda status', async () => {
  const c = await db.connect()
  try {
    await c.query('begin')
    const { rows: [a] } = await c.query(`insert into agendamentos
      (servico_id, profissional_id, inicio, fim, cliente_nome, cliente_telefone)
      values ($1, $2, now() + interval '5 min', now() + interval '35 min', 'Cliente', '92999990000')
      returning id`, [servico, bia])
    await c.query('set local role authenticated')
    await c.query(`select set_config('request.jwt.claim.sub', $1, true)`, [userAna])
    assert.equal((await c.query(`update agendamentos set status = 'cancelado' where id = $1`, [a.id])).rowCount, 1)
  } finally {
    await c.query('rollback')
    c.release()
  }
  await assert.rejects(como('anon', (q) => q(`update agendamentos set status = 'realizado'`)), { code: '42501' })
})
