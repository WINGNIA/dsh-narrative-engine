import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { apply as installPlugin } from '../index.js'

/**
 * 一个很小的宿主替身：够跑 apply(ctx) 注册的 narrative 工具和 pre-step，
 * 文件读写走真实临时目录（.narrative/state.json）。
 */
function makeHarness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'narrative-engine-fix-'))
  const listeners = new Map()
  let toolDef = null
  const ctx = {
    on(name, fn) {
      const list = listeners.get(name) ?? []
      list.push(fn)
      listeners.set(name, list)
      return () => {}
    },
    effect(fn) {
      return fn()
    },
    inject() {},
    get() {
      return undefined
    },
    tools: {
      register(def) {
        toolDef = def
        return () => {}
      },
    },
  }
  installPlugin(ctx)

  const session = {
    header: { id: 'session-runtime-test', cwd: dir, agentPreset: 'narrative' },
    messages: [],
    deriveMessages() {
      return this.messages
    },
  }
  const agent = { session }
  const msg = (id, role, text, source) => ({
    id,
    role,
    content: [{ type: 'text', text }],
    ...(source ? { source } : {}),
  })
  const user = (id, text) => msg(id, 'user', text, { kind: 'user' })
  const assistant = (id, text) => msg(id, 'assistant', text)
  const push = (...list) => session.messages.push(...list)

  async function preStep({ turn, step, messages = [] }) {
    const payload = { agent, turn, step, messages: messages.slice() }
    const base = { kind: 'enter', messages: messages.slice() }
    const out = await listeners.get('agent/pre-step')[0](payload, async () => base)
    // 这一 step 的 messages 被接纳后进历史（模拟真实 loop 的 commit）
    if (out && Array.isArray(out.messages)) {
      for (const m of out.messages) if (!session.messages.includes(m)) session.messages.push(m)
    }
    return out
  }

  async function call(args) {
    return await toolDef.execute(args, { agent })
  }

  function state() {
    return JSON.parse(fs.readFileSync(path.join(dir, '.narrative', 'state.json'), 'utf8'))
  }

  function cleanup() {
    fs.rmSync(dir, { recursive: true, force: true })
  }

  return { dir, ctx, agent, session, user, assistant, push, preStep, call, state, cleanup }
}

const SETUP_ARGS = {
  action: 'setup',
  world: {
    title: '修复测试局',
    identity: '你是测试用的叙事引擎。',
    player: '沈砚，游方郎中。',
    tone: '冷峻。',
    banned: ['他平淡地说'],
  },
  characters: [{ name: '阿蘅', triggers: ['阿蘅'], text: '沈砚的搭档。' }],
  scenes: [
    { name: '第一幕·雨夜', max: 4, exit: ['离场'] },
    { name: '第二幕·清晨', max: 5, exit: ['收尾'] },
  ],
}

function panelText({ day = 1, hp = 100, sp = 100, points = 0, location = '第一幕·雨夜', attitude = '看着你。' } = {}) {
  return [
    '【状态面板】',
    `天数：第 ${day} 天`,
    '时段：夜',
    `地点：${location}`,
    `生命值：${hp}/100`,
    `精神值：${sp}/100`,
    `点数：${points}`,
    '场景寿命：2/4 轮，还剩 2 轮',
    `她对你的态度：${attitude}`,
    'rev=3',
    '',
    '你在灯下看了他一眼。',
    '',
    '1. **往前走**：推门。',
    '2. **先查一查**：看桌面。',
    '3. **退回去**：离开。',
  ].join('\n')
}

test('setup 自动进入第一个场景：life.max 写入账本，不再是 max=0', async () => {
  const h = makeHarness()
  try {
    // 未配置：开局问答卡
    const c1 = await h.preStep({ turn: 1, step: 1, messages: [h.user('u1', '你好')] })
    assert.match(c1.messages.at(-1).content[0].text, /【开机卡｜开局问答/)
    assert.equal(c1.messages.length, 2, '只有玩家消息 + 一张开局卡')

    h.push(h.assistant('a1', '你好，开局前先确认四件事。'))
    // setup 前：仍是未配置状态，贴开局卡
    const c2 = await h.preStep({ turn: 2, step: 1, messages: [h.user('u2', '四项都定：世界、我、搭档、悬疑。')] })
    assert.match(c2.messages.at(-1).content[0].text, /【开机卡｜开局问答/)

    const setup = await h.call(SETUP_ARGS)
    assert.equal(setup.ok, true, setup.text)
    let st = h.state()
    assert.equal(st.scene.id, 'scene-1')
    assert.equal(st.scene.name, '第一幕·雨夜')
    assert.equal(st.scene.location, '第一幕·雨夜')
    assert.equal(st.scene.life.max, 4)
    assert.equal(st.scene.life.used, 0)
    assert.equal(st.scene.life.exit, '离场')
    assert.equal(st.rev, 1)

    // setup 完成后的下一个 step：补一张正式开机卡，寿命 +1（这个玩家回合=第1轮）
    const c3 = await h.preStep({ turn: 2, step: 2, messages: [] })
    const text3 = c3.messages.at(-1).content[0].text
    assert.match(text3, /【开机卡｜系统注入/)
    assert.match(text3, /三个选项：一个往前推、一个往深挖、一个离开现场/)
    assert.match(text3, /4\. 场景寿命 1\/4 轮，还剩 3 轮/)
    st = h.state()
    assert.equal(st.scene.life.used, 1)
    assert.equal(st.scene.life.max, 4)

    // 同一回合后面的工具续步：不再贴卡，寿命也不再多涨
    const before = h.state()
    const c4 = await h.preStep({ turn: 2, step: 3, messages: [] })
    assert.equal(c4.messages.length, 0, '同一回合后续 step 不应再贴卡')
    assert.equal(h.state().scene.life.used, before.scene.life.used)
  } finally {
    h.cleanup()
  }
})

test('同一玩家回合只贴一张卡、寿命只 +1；下一回合再 +1', async () => {
  const h = makeHarness()
  try {
    h.push(h.user('u1', '你好'))
    await h.preStep({ turn: 1, step: 1, messages: [] })
    h.push(h.assistant('a1', '开局四问'))
    await h.preStep({ turn: 2, step: 1, messages: [h.user('u2', '设定')] })
    await h.call(SETUP_ARGS)
    await h.preStep({ turn: 2, step: 2, messages: [] })
    assert.equal(h.state().scene.life.used, 1)

    // 玩家第 1 个正式行动
    const c = await h.preStep({ turn: 3, step: 1, messages: [h.user('u3', '1')] })
    assert.equal(c.messages.filter((m) => m.content?.[0]?.text?.includes('【开机卡｜系统注入')).length, 1)
    assert.equal(h.state().scene.life.used, 2)
    // 这一回合的多个工具续步（模拟 4 步）：全是空 messages，不应再贴卡
    for (let step = 2; step <= 5; step += 1) {
      const out = await h.preStep({ turn: 3, step, messages: [] })
      assert.equal(out.messages.length, 0, `step ${step} 不应追加卡`)
    }
    assert.equal(h.state().scene.life.used, 2, '4 个后续 step 都不该重复推进寿命')

    // 下一玩家回合：+1
    await h.preStep({ turn: 4, step: 1, messages: [h.user('u4', '2')] })
    assert.equal(h.state().scene.life.used, 3)
  } finally {
    h.cleanup()
  }
})

test('数值自检不再跨版本误报：回合中扣 SP 不会触发“抄错了”', async () => {
  const h = makeHarness()
  try {
    h.push(h.user('u1', '你好'))
    await h.preStep({ turn: 1, step: 1, messages: [] })
    h.push(h.assistant('a1', '开局四问'))
    await h.preStep({ turn: 2, step: 1, messages: [h.user('u2', '设定')] })
    await h.call(SETUP_ARGS)
    await h.preStep({ turn: 2, step: 2, messages: [] })
    // 上一轮终稿（数字对账）
    h.push(h.assistant('a2', panelText({ sp: 100 })))

    // 新回合：先贴卡（advance life → 2/4）
    const c = await h.preStep({ turn: 3, step: 1, messages: [h.user('u3', '1')] })
    assert.match(c.messages.at(-1).content[0].text, /场景寿命 2\/4 轮，还剩 2 轮/)
    assert.doesNotMatch(c.messages.at(-1).content[0].text, /抄错/)

    // 本回合中途扣 SP：这是合法的新值，不该回头骂上一轮“抄错”
    const a = await h.call({ action: 'apply', ops: [{ op: 'inc', path: 'resources.sp', value: -10 }] })
    assert.equal(a.ok, true, a.text)
    assert.match(a.text, /精神值：90\/100/)
    assert.match(a.text, /场景寿命：2\/4 轮，还剩 2 轮/, 'apply 回执必须带回场景寿命')
    const after = h.state()
    const cont = await h.preStep({ turn: 3, step: 2, messages: [] })
    assert.equal(cont.messages.length, 0, '扣 SP 后的续步不应再贴卡')
    assert.equal(h.state().scene.life.used, after.scene.life.used)
    assert.equal(h.state().resources.sp, 90)

    // 本轮终稿按 90 写；下一回合的卡不该有“精神值抄错”
    h.push(h.assistant('a3', panelText({ sp: 90 })))
    const next = await h.preStep({ turn: 4, step: 1, messages: [h.user('u4', '2')] })
    const card = next.messages.at(-1).content[0].text
    assert.doesNotMatch(card, /精神值|抄错/)
    assert.doesNotMatch(card, /缺状态面板/)
    assert.match(card, /场景寿命 3\/4 轮，还剩 1 轮/)

    // 到 4/4 时，卡上必须明说收尾
    h.push(h.assistant('a4', panelText({ sp: 90 }).replace('2/4', '3/4')))
    const last = await h.preStep({ turn: 5, step: 1, messages: [h.user('u5', '3')] })
    assert.match(last.messages.at(-1).content[0].text, /必须收尾/)
  } finally {
    h.cleanup()
  }
})

test('模型不能再手写 scene.id / scene.name / scene.life.*；scene(id) 可以换场景', async () => {
  const h = makeHarness()
  try {
    await h.call(SETUP_ARGS)
    for (const op of [
      { op: 'inc', path: 'scene.life.used', value: 1 },
      { op: 'set', path: 'scene.life.max', value: 99 },
      { op: 'set', path: 'scene.id', value: 'scene-2' },
      { op: 'set', path: 'scene.name', value: '伪造' },
    ]) {
      const r = await h.call({ action: 'apply', ops: [op] })
      assert.equal(r.ok, false, `${op.path} 应被拒绝`)
      assert.match(r.text, /引擎管理|引擎管/)
      assert.equal(r.text.includes('状态没有改动'), true)
    }
    assert.equal(h.state().rev, 1)

    // 合法的 location 仍能写，但不能借机把 id/max 也带上（原子性：整批拒绝）
    const bad = await h.call({
      action: 'apply',
      ops: [
        { op: 'set', path: 'scene.location', value: '后院' },
        { op: 'inc', path: 'scene.life.used', value: 1 },
      ],
    })
    assert.equal(bad.ok, false)
    assert.equal(h.state().scene.location, '第一幕·雨夜')

    // 换场景只走 scene(id)：把 id/name/max/exit 一起写上、used 归零
    const sw = await h.call({ action: 'scene', id: 'scene-2' })
    assert.equal(sw.ok, true, sw.text)
    const st = h.state()
    assert.equal(st.scene.id, 'scene-2')
    assert.equal(st.scene.name, '第二幕·清晨')
    assert.equal(st.scene.life.max, 5)
    assert.equal(st.scene.life.used, 0)
    assert.equal(st.scene.life.exit, '收尾')

    const okNormal = await h.call({ action: 'apply', ops: [{ op: 'set', path: 'scene.location', value: '城南客栈' }] })
    assert.equal(okNormal.ok, true)
    assert.equal(h.state().scene.location, '城南客栈')
  } finally {
    h.cleanup()
  }
})

test('read / apply 回执能看到账本速览；detail=full 能看到全部标记；consume 能交付物品', async () => {
  const h = makeHarness()
  try {
    await h.call(SETUP_ARGS)
    let r = await h.call({
      action: 'apply',
      ops: [
        { op: 'push', path: 'inventory', value: { name: '铜钥匙', qty: 1 } },
        { op: 'push', path: 'inventory', value: { name: '暗账', qty: 1 } },
        { op: 'push', path: 'goals', value: { text: '查清镖局的事', progress: 10 } },
        { op: 'set', path: 'flags.镖单有异', value: true },
        { op: 'set', path: 'flags.夜里有人敲门', value: true },
        { op: 'set', path: 'relations.阿蘅.level', value: 4 },
        { op: 'set', path: 'relations.阿蘅.affinity', value: 60 },
        { op: 'set', path: 'relations.阿蘅.note', value: '把酒壶塞到你手里。' },
      ],
    })
    assert.equal(r.ok, true, r.text)
    assert.match(r.text, /物品（2）：铜钥匙×1 \/ 暗账×1/)
    assert.match(r.text, /目标（1）：查清镖局的事\[active 10% g1\]/)
    assert.match(r.text, /标记（共 2，最近 2）：镖单有异=true；夜里有人敲门=true/)
    assert.match(r.text, /场景寿命：0\/4 轮，还剩 4 轮/)

    const rd = await h.call({ action: 'read' })
    assert.match(rd.text, /【账本速览】|物品（2）：/)
    assert.match(rd.text, /上次态度|关系：/)
    assert.doesNotMatch(rd.text, /场景：临江镖局/, '不要再回站旧的场景行')

    // 加够 10 个标记：brief 只回最近 8，full 全回
    for (let i = 1; i <= 8; i += 1) {
      await h.call({ action: 'apply', ops: [{ op: 'set', path: `flags.补充${i}`, value: true }] })
    }
    const rdBrief = await h.call({ action: 'read' })
    assert.match(rdBrief.text, /标记（共 10，最近 8）/)
    assert.match(rdBrief.text, /补充8=true/)
    assert.doesNotMatch(rdBrief.text, /镖单有异=true/, 'brief 默认只回最近 8 个')
    const rdFull = await h.call({ action: 'read', detail: 'full' })
    assert.match(rdFull.text, /标记（共 10）：/)
    assert.match(rdFull.text, /镖单有异=true/)
    assert.match(rdFull.text, /当前目标|查清镖局的事/)

    const c = await h.call({ action: 'apply', ops: [{ op: 'consume', path: 'inventory', value: { name: '铜钥匙' } }] })
    assert.equal(c.ok, true, c.text)
    assert.doesNotMatch(h.call ? (await h.call({ action: 'read' })).text : '', /铜钥匙/)
    const st = h.state()
    assert.equal(st.inventory.length, 1)
    assert.equal(st.inventory[0].name, '暗账')

    const tooMany = await h.call({ action: 'apply', ops: [{ op: 'consume', path: 'inventory', value: { name: '暗账', qty: 2 } }] })
    assert.equal(tooMany.ok, false)
    assert.match(tooMany.text, /不能取用 2 件/)
    assert.equal(h.state().inventory.length, 1, '被拒后状态不变')
  } finally {
    h.cleanup()
  }
})

test('重开旧局：reset / setup 之后同一回合就补新局正式卡（0.2.2 回归）', async () => {
  const h = makeHarness()
  try {
    await h.call(SETUP_ARGS)
    const c1 = await h.preStep({ turn: 1, step: 1, messages: [h.user('u1', '开始')] })
    assert.match(c1.messages.at(-1).content[0].text, /第一幕·雨夜/)
    assert.match(c1.messages.at(-1).content[0].text, /沈砚/)

    // 模型 reset
    const reset = await h.call({ action: 'reset' })
    assert.equal(reset.ok, true)
    const c2 = await h.preStep({ turn: 1, step: 2, messages: [] })
    assert.ok(c2.messages.length > 0, 'reset 后的同回合下一步应重贴新状态的卡')
    assert.match(c2.messages.at(-1).content[0].text, /【开机卡｜系统注入/)

    // setup 新局
    const setup2 = await h.call({
      ...SETUP_ARGS,
      world: { ...SETUP_ARGS.world, title: '第二局', identity: '你是第二局的叙事引擎。', player: '新玩家甲乙。' },
      characters: [{ name: '新角色', triggers: ['新角色'], text: '第二局的新角色。' }],
      scenes: [{ name: '第二幕·黎明', max: 4, exit: ['收尾'] }],
    })
    assert.equal(setup2.ok, true, setup2.text)
    const c3 = await h.preStep({ turn: 1, step: 3, messages: [] })
    const t3 = c3.messages.at(-1).content[0].text
    assert.match(t3, /【开机卡｜系统注入/)
    assert.match(t3, /新玩家甲乙/)
    assert.match(t3, /第二幕·黎明/)
    assert.match(t3, /【词条：新角色】/)
    assert.equal(h.state().scene.life.used, 1)

    // 同一回合再往后走：不重复贴
    const c4 = await h.preStep({ turn: 1, step: 4, messages: [] })
    assert.equal(c4.messages.length, 0, '补过新卡后，同一回合的后续 step 不应再贴')
    assert.equal(h.state().scene.life.used, 1)

    // 下一玩家回合恢复正常：+1
    const c5 = await h.preStep({ turn: 2, step: 1, messages: [h.user('u2', '继续')] })
    assert.match(c5.messages.at(-1).content[0].text, /场景寿命 2\/4 轮/)
  } finally {
    h.cleanup()
  }
})

test('目标进度可以 set/inc/完成；journal 可以 set 更正错字（0.2.2 新增）', async () => {
  const h = makeHarness()
  try {
    await h.call(SETUP_ARGS)
    let r = await h.call({
      action: 'apply',
      ops: [
        { op: 'push', path: 'goals', value: { text: '查清镖局的事' } },
        { op: 'push', path: 'journal', value: { text: '辰时三刻画？' } },
      ],
    })
    assert.equal(r.ok, true, r.text)
    assert.match(r.text, /查清镖局的事\[active 0% g1\]/)

    r = await h.call({ action: 'apply', ops: [{ op: 'set', path: 'goals.g1.progress', value: 40 }] })
    assert.equal(r.ok, true, r.text)
    r = await h.call({ action: 'apply', ops: [{ op: 'inc', path: 'goals.g1.progress', value: 20 }] })
    assert.equal(r.ok, true, r.text)
    assert.equal(h.state().goals[0].progress, 60)
    r = await h.call({ action: 'apply', ops: [{ op: 'set', path: 'goals.g1.status', value: 'done' }] })
    assert.equal(r.ok, true, r.text)
    assert.equal(h.state().goals[0].status, 'done')

    // 越界整批拒绝，状态不变
    const before = h.state().rev
    r = await h.call({ action: 'apply', ops: [{ op: 'set', path: 'goals.g1.progress', value: 120 }] })
    assert.equal(r.ok, false)
    assert.equal(h.state().rev, before)

    // journal 更正
    r = await h.call({ action: 'apply', ops: [{ op: 'set', path: 'journal.1.text', value: '辰时三刻。' }] })
    assert.equal(r.ok, true, r.text)
    assert.equal(h.state().journal[0].text, '辰时三刻。')

    // 不存在的 seq、空 text 都被拒
    r = await h.call({ action: 'apply', ops: [{ op: 'set', path: 'journal.99.text', value: 'x' }] })
    assert.equal(r.ok, false)
    assert.match(r.text, /没有 seq=99/)
    r = await h.call({ action: 'apply', ops: [{ op: 'set', path: 'journal.1.text', value: '   ' }] })
    assert.equal(r.ok, false)
  } finally {
    h.cleanup()
  }
})

test('scene(id, location=…) 可以带细分地点；地点对不上场景名时 apply 只提醒不拒绝', async () => {
  const h = makeHarness()
  try {
    await h.call(SETUP_ARGS)
    let r = await h.call({ action: 'scene', id: 'scene-2', location: '后院·井边' })
    assert.equal(r.ok, true, r.text)
    let st = h.state()
    assert.equal(st.scene.name, '第二幕·清晨')
    assert.equal(st.scene.location, '后院·井边')
    assert.match(r.text, /地点：后院·井边/)

    r = await h.call({ action: 'apply', ops: [{ op: 'set', path: 'scene.location', value: '城南客栈' }] })
    assert.equal(r.ok, true)
    assert.match(r.text, /对不上/)
    r = await h.call({ action: 'apply', ops: [{ op: 'set', path: 'scene.location', value: '第二幕·清晨的井台' }] })
    assert.equal(r.ok, true)
    assert.doesNotMatch(r.text, /对不上/)
  } finally {
    h.cleanup()
  }
})

test('narrative 工具 action=version：返回版本检查结果与 DSH 兼容范围', async () => {
  const h = makeHarness()
  try {
    const r = await h.call({ action: 'version' })
    assert.equal(r.ok, true, r.text)
    assert.match(r.text, /版本检查通过/)
    assert.match(r.text, /运行时 0\.2\.2/)
    assert.match(r.text, /内核 0\.2\.2/)
    assert.match(r.text, /DSH 兼容范围：\^0\.3\.0-rc\.4/)
    assert.equal(r.version.ok, true)
    assert.equal(r.version.packageVersion, r.version.runtimeVersion)
  } finally {
    h.cleanup()
  }
})
