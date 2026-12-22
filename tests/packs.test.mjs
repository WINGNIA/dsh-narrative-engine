import test from 'node:test'
import assert from 'node:assert/strict'

import {
  checkFormat,
  checkLifespan,
  checkNumbers,
  defaultCards,
  defaultPanel,
  defaultScenes,
  defaultWorld,
  isConfigured,
  locationFitsScene,
  matchCards,
  renderAnchorCard,
  renderCards,
  renderPanel,
  renderSetupCard,
  runChecks,
  sceneStatus,
  selectCards,
} from '../packs.js'
import { createState } from '../engine.js'

/** 已配置好的世界：开机卡测试要用它，不能拿默认包（默认包是未配置状态）。 */
const configuredWorld = () => ({ ...defaultWorld(), configured: true, title: '末日恋爱' })

function stateWith(overrides = {}) {
  const s = createState()
  s.clock = { ...s.clock, day: 64, phase: '上午', weather: '晴', date: '' }
  s.scene = { ...s.scene, location: '废弃工厂三层', name: '废墟超市探索', life: { used: 3, max: 8, exit: '拿到关键物资' } }
  s.resources = { hp: 100, sp: 80, points: 230, money: 0 }
  s.relations = { 妮娅: { level: 3, affinity: 40, suspicion: 0 } }
  s.goals = [{ id: 'g1', text: '撑过这个冬天', progress: 20, status: 'active' }]
  s.inventory = [{ name: '水', qty: 3 }]
  return { ...s, ...overrides }
}

test('词条：触发词命中会带上常驻词条', () => {
  const hit = matchCards(defaultCards(), '我看向她的手链')
  assert.ok(hit.has('band'), '手链应该被触发')
  assert.ok(hit.has('nia'), '妮娅是常驻，必须一直在')
  assert.equal(hit.get('nia'), '常驻')
})

test('词条：递归触发会从命中词条里叫出别的词条', () => {
  // band 的正文里有「她」，而 nia 的触发词含「她」
  const cards = {
    cards: [
      { id: 'a', name: '甲', load: 'trigger', triggers: ['钥匙'], text: '钥匙上刻着乙的名字' },
      { id: 'b', name: '乙', load: 'trigger', triggers: ['乙'], text: '乙是看门人' },
    ],
  }
  const hit = matchCards(cards, '我拿起钥匙')
  assert.ok(hit.has('a'))
  assert.ok(hit.has('b'), '应通过甲的正文递归叫出乙')
})

test('词条：预算不够时砍掉低优先级，常驻不砍', () => {
  const cards = {
    budget: 60,
    cards: [
      { id: 'must', name: '核心', load: 'always', priority: 10, triggers: [], text: '核心设定，很短' },
      { id: 'big', name: '大块', load: 'trigger', priority: 50, triggers: ['测试'], text: '这是一段很长的设定'.repeat(20) },
    ],
  }
  const r = selectCards(cards, '测试一下')
  const ids = r.picked.map((c) => c.id)
  assert.ok(ids.includes('must'), '常驻不能被预算砍掉')
  assert.ok(r.dropped.some((d) => d.id === 'big'), '大块应因预算被裁')
  assert.ok(r.used <= r.budget)
})

test('面板：简版不出现只在全版里的字段', () => {
  const brief = renderPanel(stateWith(), defaultPanel(), 'brief')
  assert.match(brief, /第 64 天/)
  assert.match(brief, /生命值/)
  assert.match(brief, /场景寿命/)
  assert.doesNotMatch(brief, /物品/)
  assert.doesNotMatch(brief, /当前目标/)
})

test('面板：全版带上物品与目标', () => {
  const full = renderPanel(stateWith(), defaultPanel(), 'full')
  assert.match(full, /物品/)
  assert.match(full, /撑过这个冬天/)
})

test('面板：AI 字段留占位，不让引擎编态度', () => {
  const brief = renderPanel(stateWith(), defaultPanel(), 'brief')
  assert.match(brief, /她对你的态度/)
  assert.match(brief, /你写一句/)
})

test('场景寿命：剩余轮数会算出来，到点会明说', () => {
  const s = stateWith()
  assert.match(sceneStatus(s), /3\/8/)
  s.scene.life.used = 8
  assert.match(sceneStatus(s), /必须收尾/)
})

test('开机卡：三十行以内，且必须项齐全', () => {
  const st = stateWith()
  const card = renderAnchorCard({
    world: configuredWorld(),
    state: st,
    panel: defaultPanel(),
    cards: '',
  })
  assert.ok(card.lines <= 30, `开机卡 ${card.lines} 行，超了`)
  assert.match(card.text, /■ 我是谁/)
  assert.match(card.text, /■ 这一轮必须/)
  assert.match(card.text, /原样抄/)
  assert.match(card.text, /场景寿命/)
  assert.match(card.text, /【开机卡结束】/)
})

test('开机卡：命中多条词条时不再截掉词条块（0.2.2 回归）', () => {
  const st = stateWith()
  const longCards = Array.from({ length: 12 }, (_, i) => `【词条：条目${i}】内容内容内容`).join('\n')
  const card = renderAnchorCard({ world: configuredWorld(), state: st, cards: longCards })
  assert.equal(card.truncated, false, '不该再因为超行数截词条')
  assert.equal(card.cardLines, 12)
  assert.match(card.text, /【词条：条目0】/)
  assert.match(card.text, /【词条：条目11】/)
  assert.ok(card.baseLines <= 30, `主干 ${card.baseLines} 行，超了`)
})

test('开机卡：renderCards 一条一行；4 条命中全在且主干 ≤30 行', () => {
  const st = stateWith()
  const picked = ['顾停舟', '祝青雀', '闻鹤年', '岑少衡'].map((name, i) => ({
    name,
    text: `${name}的设定，第 ${i + 1} 条。`,
  }))
  const rendered = renderCards(picked)
  assert.equal(rendered.split('\n').length, 4, '每条词条只占一行')
  assert.match(rendered, /^【词条：顾停舟】顾停舟的设定/)
  const card = renderAnchorCard({ world: configuredWorld(), state: st, panel: defaultPanel(), cards: rendered })
  assert.equal(card.truncated, false)
  assert.equal(card.cardLines, 4)
  assert.match(card.text, /【词条：顾停舟】/)
  assert.match(card.text, /【词条：岑少衡】/)
  assert.ok(card.baseLines <= 30, `主干 ${card.baseLines} 行，超了 30 行`)
  assert.equal(card.lines, card.baseLines + 1 + 4, '总行数 = 主干 + 词条块标题 + 4 条词条')
})

test('开机卡：三分法与场景寿命同时在；账本速览不挤掉词条、主干不超 30 行', () => {
  const st = stateWith()
  st.flags = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`线索${i}`, true]))
  st.inventory = [{ name: '铜钥匙', qty: 1 }, { name: '暗账', qty: 1 }, { name: '膏包', qty: 1 }]
  st.goals = [{ id: 'g1', text: '查清镖局的事', progress: 10, status: 'active' }]
  const cards = '【词条：阿蘅】沈砚的搭档，爽利机敏。'
  const card = renderAnchorCard({ world: configuredWorld(), state: st, panel: defaultPanel(), cards })
  assert.equal(card.truncated, false, '账本速览不应挤掉词条块')
  assert.ok(card.baseLines <= 30, `主干 ${card.baseLines} 行，超了 30 行`)
  assert.match(card.text, /3\. 三个选项：一个往前推、一个往深挖、一个离开现场/)
  assert.match(card.text, /4\. 场景寿命 3\/8 轮，还剩 5 轮/)
  assert.match(card.text, /■ 账本速览/)
  assert.match(card.text, /物品：/)
  assert.match(card.text, /目标：查清镖局的事（10% · g1）/)
  assert.match(card.text, /标记（共 25，最近 4）：线索21=true/)
  assert.match(card.text, /【词条：阿蘅】/)
})

test('场景地点：地点在场景名里（含子地点）算对上，不沾边算对不上', () => {
  assert.equal(locationFitsScene('西灯堤·退潮暗渠·旧闸房', '西灯堤·退潮暗渠'), true)
  assert.equal(locationFitsScene('西灯堤·退潮暗渠', '西灯堤·退潮暗渠'), true)
  assert.equal(locationFitsScene('油车巷·巷口汤摊', '七盏盐灯·灯行会'), false)
  assert.equal(locationFitsScene('', '七盏盐灯·灯行会'), true)
})

test('场景寿命：max=0 时不再说「无上限」，明确写未启用', () => {
  const s = stateWith()
  s.scene.life.max = 0
  assert.match(sceneStatus(s), /未启用/)
  assert.doesNotMatch(sceneStatus(s), /无上限/)
  const p = renderPanel(s, defaultPanel(), 'brief')
  assert.match(p, /未启用/)
  assert.doesNotMatch(p, /无上限/)
})

test('格式检查：合格的三段式通过', () => {
  const text = [
    '【状态面板】',
    '第 64 天 · 上午',
    'HP 100/100',
    '',
    '她站在两步外等你决定，没催。',
    '',
    '1. 推开仓储间的门',
    '2. 先听里面的动静',
    '3. 退回入口',
  ].join('\n')
  const r = checkFormat(text)
  assert.equal(r.ok, true, JSON.stringify(r.issues))
  assert.equal(r.optionCount, 3)
})

test('格式检查：缺面板或缺口选项都要报出来', () => {
  const noPanel = checkFormat('随便写了一段。\n1. 走\n2. 留')
  assert.equal(noPanel.hasPanel, false)
  assert.ok(noPanel.issues.some((i) => /面板/.test(i)))

  const noOptions = checkFormat('【状态面板】\n第 1 天\n然后她走了。')
  assert.equal(noOptions.hasOptions, false)
  assert.ok(noOptions.issues.some((i) => /选项/.test(i)))
})

test('格式检查：选项写在面板前面算顺序错误', () => {
  const text = ['1. 走', '2. 留', '【状态面板】', '第 1 天'].join('\n')
  const r = checkFormat(text)
  assert.equal(r.order, false)
  assert.ok(r.issues.some((i) => /顺序/.test(i)))
})

test('数字检查：账本里的数没抄进面板要报', () => {
  const st = stateWith()
  const good = '【状态面板】\n第 64 天 · HP 100 · SP 80 · 点数 230\n\n叙事\n\n1. 走\n2. 留'
  const bad = '【状态面板】\n第 64 天 · HP 100\n\n叙事\n\n1. 走\n2. 留'
  assert.equal(checkNumbers(good, st).ok, true)
  const r = checkNumbers(bad, st)
  assert.equal(r.ok, false)
  assert.ok(r.missing.some((m) => m.label === '精神值'))
})

test('寿命检查：到上限就是 expired', () => {
  const st = stateWith()
  assert.equal(checkLifespan(st).ok, true)
  st.scene.life.used = 8
  const r = checkLifespan(st, { name: '废墟超市探索' })
  assert.equal(r.ok, false)
  assert.equal(r.state, 'expired')
})

test('自检合流：不合格会给出下一轮的硬建议', () => {
  const st = stateWith()
  const r = runChecks({ text: '【状态面板】\n第 64 天\n\n她走了。', state: st })
  assert.equal(r.ok, false)
  assert.match(r.advice, /选项|数字|收尾/)
  assert.equal(r.severity, 'high')
})

test('自检合流：全合格时没有建议', () => {
  const st = stateWith()
  const text = ['【状态面板】', '第 64 天 · HP 100 · SP 80 · 点数 230', '', '她站着没动。', '', '1. 走', '2. 留', '3. 问'].join('\n')
  const r = runChecks({ text, state: st })
  assert.equal(r.ok, true)
  assert.equal(r.advice, '')
})

test('默认包自带示例场景，触发器能选中', () => {
  const scenes = defaultScenes()
  assert.equal(scenes.scenes.length >= 1, true)
  assert.equal(scenes.scenes[0].max, 8)
})

test('未配置世界时只问开局，不念任何设定', () => {
  const card = renderAnchorCard({ world: defaultWorld(), state: stateWith() })
  assert.match(card.text, /开局问答/)
  assert.doesNotMatch(card.text, /■ 我是谁/)
  assert.doesNotMatch(card.text, /妮娅/, '没配置过就不许把示例角色念出来')
  assert.equal(card.setup, true)
  assert.match(renderSetupCard(), /narrative\(action="setup"\)/)
})

test('isConfigured：示例默认包算未配置，改过就是已配置', () => {
  assert.equal(isConfigured(defaultWorld()), false)
  assert.equal(isConfigured({ ...defaultWorld(), configured: true }), true)
  assert.equal(isConfigured({ title: '民国谍战 · 上海 1937' }), true)
  assert.equal(isConfigured({ title: '' }), false)
  assert.equal(isConfigured(null), false)
})
