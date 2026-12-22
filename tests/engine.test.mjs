import test from 'node:test'
import assert from 'node:assert/strict'

import {
  ENGINE_VERSION,
  STATE_SCHEMA,
  applyOps,
  createState,
  summarize,
  tally,
  validateState,
} from '../engine.js'

const fresh = () => createState()

test('新状态自带合法骨架，没有 error', () => {
  const issues = validateState(fresh())
  assert.equal(tally(issues).errors, 0, JSON.stringify(issues))
  assert.equal(fresh().schema, STATE_SCHEMA)
  assert.equal(fresh().engine, ENGINE_VERSION)
})

test('set 场景与 inc 资源可以一起提交', () => {
  const r = applyOps(fresh(), [
    { op: 'set', path: 'scene.location', value: '76号审讯室' },
    { op: 'set', path: 'clock.date', value: '1937-11-11' },
    { op: 'inc', path: 'resources.points', value: 15 },
  ])
  assert.equal(r.ok, true, JSON.stringify(r.issues))
  assert.equal(r.state.scene.location, '76号审讯室')
  assert.equal(r.state.resources.points, 15)
  assert.equal(r.state.rev, 1)
  assert.ok(r.state.updatedAt)
})

test('资源越界会报错并整体回滚，rev 不动', () => {
  const base = fresh()
  const r = applyOps(base, [
    { op: 'inc', path: 'resources.hp', value: -200 },
  ])
  assert.equal(r.ok, false)
  assert.equal(r.state, base)
  assert.equal(base.resources.hp, 100)
  assert.equal(base.rev, 0)
  assert.ok(r.issues.some((i) => i.level === 'error' && i.path === 'resources.hp'))
})

test('一批里有一条错，前面几条也不生效（原子性）', () => {
  const base = fresh()
  const r = applyOps(base, [
    { op: 'set', path: 'scene.location', value: '外滩' },
    { op: 'set', path: '不存在的顶层键.x', value: 1 },
  ])
  assert.equal(r.ok, false)
  assert.equal(r.state.scene.location, '')
  assert.ok(r.applied.length >= 1)
})

test('时间不能倒流', () => {
  const first = applyOps(fresh(), [{ op: 'set', path: 'clock.day', value: 10 }])
  assert.equal(first.ok, true)
  const back = applyOps(first.state, [{ op: 'set', path: 'clock.day', value: 3 }])
  assert.equal(back.ok, false)
  assert.ok(back.issues.some((i) => i.path === 'clock.day' && /倒流/.test(i.message)))
})

test('day 只能前进，inc 的增量必须是正整数', () => {
  const r = applyOps(fresh(), [{ op: 'inc', path: 'clock.day', value: 0 }])
  assert.equal(r.ok, false)
  const ok = applyOps(fresh(), [{ op: 'inc', path: 'clock.day', value: 2 }])
  assert.equal(ok.ok, true)
  assert.equal(ok.state.clock.day, 3)
})

test('关系卡第一次出现会自动补齐默认字段', () => {
  const r = applyOps(fresh(), [
    { op: 'inc', path: 'relations.叶卿红.affinity', value: 5 },
    { op: 'set', path: 'relations.叶卿红.level', value: 2 },
  ])
  assert.equal(r.ok, true, JSON.stringify(r.issues))
  assert.deepEqual(r.state.relations['叶卿红'], { level: 2, affinity: 5, suspicion: 0 })
})

test('关系等级超过 9 会报错', () => {
  const r = applyOps(fresh(), [{ op: 'set', path: 'relations.叶卿红.level', value: 99 }])
  assert.equal(r.ok, false)
  assert.ok(r.issues.some((i) => /level/.test(i.path)))
})

test('日志自动补 seq 与 day', () => {
  const r = applyOps(fresh(), [
    { op: 'push', path: 'journal', value: { text: '第一次接触' } },
    { op: 'push', path: 'journal', value: { text: '第二次接触' } },
  ])
  assert.equal(r.ok, true, JSON.stringify(r.issues))
  assert.deepEqual(r.state.journal.map((e) => e.seq), [1, 2])
  assert.equal(r.state.journal[0].day, 1)
})

test('数组键不能用 set 整体覆盖', () => {
  const r = applyOps(fresh(), [{ op: 'set', path: 'journal', value: [] }])
  assert.equal(r.ok, false)
  assert.ok(r.issues.some((i) => /只能用 push/.test(i.message)))
})

test('物品同名会合并数量', () => {
  const r = applyOps(fresh(), [
    { op: 'push', path: 'inventory', value: { name: '白饭', qty: 2 } },
    { op: 'push', path: 'inventory', value: { name: '白饭', qty: 3 } },
  ])
  assert.equal(r.ok, true)
  assert.equal(r.state.inventory.length, 1)
  assert.equal(r.state.inventory[0].qty, 5)
})

test('未知 op 被拒绝', () => {
  const r = applyOps(fresh(), [{ op: 'delete', path: 'scene.location' }])
  assert.equal(r.ok, false)
  assert.ok(r.issues.some((i) => /未知操作/.test(i.message)))
})

test('空单据被拒绝', () => {
  const r = applyOps(fresh(), [])
  assert.equal(r.ok, false)
})

test('摘要里能看到时间、地点、关系与最近日志', () => {
  const r = applyOps(fresh(), [
    { op: 'set', path: 'clock.date', value: '1937-11-11' },
    { op: 'set', path: 'scene.location', value: '76号' },
    { op: 'set', path: 'relations.叶卿红.level', value: 2 },
    { op: 'push', path: 'journal', value: { text: '她递来一张纸条' } },
  ])
  const text = summarize(r.state)
  assert.match(text, /第1日/)
  assert.match(text, /1937-11-11/)
  assert.match(text, /76号/)
  assert.match(text, /叶卿红 等级2/)
  assert.match(text, /纸条/)
  assert.ok(text.length < 600)
})

test('schema 不匹配时校验报错', () => {
  const bad = { ...fresh(), schema: 'something-else' }
  const issues = validateState(bad)
  assert.ok(issues.some((i) => i.path === 'schema' && i.level === 'error'))
})

test('scene.id / scene.name / scene.life.* 由引擎保留，模型 apply 被拒', () => {
  for (const op of [
    { op: 'inc', path: 'scene.life.used', value: 1 },
    { op: 'set', path: 'scene.life.max', value: 84 },
    { op: 'set', path: 'scene.id', value: 'scene-9' },
    { op: 'set', path: 'scene.name', value: '偷换' },
  ]) {
    const r = applyOps(fresh(), [op])
    assert.equal(r.ok, false, `${op.path} 应被拒绝`)
    assert.ok(r.issues.some((i) => i.level === 'error' && /引擎管/.test(i.message)))
  }
  // 引擎内部（doScene / setup）显式授权时才可写
  const ok = applyOps(
    fresh(),
    [
      { op: 'set', path: 'scene.id', value: 'scene-1' },
      { op: 'set', path: 'scene.life.max', value: 14 },
      { op: 'set', path: 'scene.life.used', value: 0 },
    ],
    { allowEngineFields: true },
  )
  assert.equal(ok.ok, true, JSON.stringify(ok.issues))
  assert.equal(ok.state.scene.life.max, 14)
})

test('consume 可以交付/消耗物品；同名自动扣数量，超量则整批拒绝', () => {
  const base = applyOps(fresh(), [
    { op: 'push', path: 'inventory', value: { name: '膏包', qty: 2 } },
    { op: 'push', path: 'inventory', value: { name: '暗账', qty: 1 } },
  ]).state
  const one = applyOps(base, [{ op: 'consume', path: 'inventory', value: { name: '膏包' } }])
  assert.equal(one.ok, true, JSON.stringify(one.issues))
  assert.equal(one.state.inventory.find((i) => i.name === '膏包').qty, 1)

  const rest = applyOps(one.state, [{ op: 'consume', path: 'inventory', value: { name: '膏包', qty: 1 } }])
  assert.equal(rest.ok, true)
  assert.equal(rest.state.inventory.some((i) => i.name === '膏包'), false, '用完的条目应移除')
  assert.equal(rest.state.inventory.length, 1)

  const tooMany = applyOps(base, [{ op: 'consume', path: 'inventory', value: { name: '暗账', qty: 2 } }])
  assert.equal(tooMany.ok, false)
  assert.equal(tooMany.state, base, '被拒时状态不变')
  const missing = applyOps(base, [{ op: 'consume', path: 'inventory', value: { name: '不存在' } }])
  assert.equal(missing.ok, false)
})
