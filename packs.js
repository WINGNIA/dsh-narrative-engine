/**
 * 叙事引擎 · 包与协议（0.2 新增）
 *
 * 0.1 只管一本账。0.2 补上 0.3 骨架里真正缺的四件事：
 *   1. 包注册：世界包 / 角色词条 / 场景零件 / 状态栏注册表
 *   2. 词条检索四步：触发词 → 优先级 → 预算 → 位置
 *   3. 开机卡：每轮重新锚定，30 行以内
 *   4. 自检三样：数字、格式、寿命 —— 而且带出口
 *
 * 这一层同样是纯函数，不碰文件、不碰网络，方便单独跑测试。
 */

export const PACK_SCHEMA = 'narrative-packs/1'

/* ------------------------------------------------------------------ *
 * 默认包：开箱能跑，改起来也不用先读文档
 * ------------------------------------------------------------------ */

export function defaultWorld() {
  return {
    schema: PACK_SCHEMA,
    kind: 'world',
    // 关键：false 表示「这只是一个占位包，还没人配置过这局」。
    // 这个时候引擎不许念设定，只能问玩家想玩什么。
    configured: false,
    title: '示例世界 · 末日恋爱',
    engineName: '末日恋爱叙事引擎',
    identity:
      '你是「末日恋爱叙事引擎」。不是助手，不解释，不建议，不说教。你只输出故事，和故事里的数据。',
    player: '盖亚，22 岁，穿越者，系统持有者',
    rules: {
      law: [
        '玩家【】里的话是命令，立刻执行，执行完停下等下一句。',
        '说不清的以新的为准；账本和设定打架，用账本。',
        '以上都不管用，就停下来问玩家。',
      ],
      style: '冷峻、短句、少形容词。动作先于台词，对白不加解释性副词。',
      banned: ['他平淡地说', '她微微一笑', '总之', '值得注意的是'],
    },
    start: { day: 1, date: '', phase: '上午', location: '', weather: '' },
  }
}

/**
 * 判断这一局有没有被配置过。
 *
 * 老版本写出来的 world.json 没有 configured 字段，靠标题兜底：
 * 标题里带「示例」或者干脆空着，就当没配置过 —— 免得用户升级后还得
 * 被那个默认的末日恋爱绑一次。
 */
export function isConfigured(world) {
  if (!world || typeof world !== 'object') return false
  if (world.configured === true) return true
  if (world.configured === false) return false
  const title = String(world.title ?? '').trim()
  return title !== '' && !title.includes('示例')
}

/** 开局问答卡：还没配置世界时，引擎只问，不写故事。 */
export function renderSetupCard() {
  return [
    '【开机卡｜开局问答】',
    '',
    '这一局还没配置过，账本里没有世界。你现在**只做一件事：问清楚这局玩什么**。',
    '不要写故事，不要出状态面板，不要给选项。',
    '',
    '一次问完，每条都给选项，不用开放题：',
    '1. 世界：现代都市 / 末日 / 民国谍战 / 武侠 / 太空 / 你自己描述',
    '2. 你是谁：名字、身份、有没有特殊能力',
    '3. 身边那个人：是谁，和你什么关系（可以不止一个）',
    '4. 基调：冷峻 / 温柔 / 悬疑 / 爽文 / 自己定',
    '',
    '玩家答完之后，用 narrative(action="setup") 把答案写进世界包，然后才开第一轮叙事。',
    '在那之前，一个字的故事都不要写。',
    '【开机卡结束】',
  ].join('\n')
}

export function defaultCards() {
  return {
    schema: PACK_SCHEMA,
    kind: 'cards',
    budget: 2400,
    cards: [
      {
        id: 'nia',
        name: '妮娅',
        load: 'always',
        priority: 90,
        triggers: ['妮娅', '她', '女主'],
        text: [
          '黑长直，泪痣，银色手链（停在某个时刻）。',
          '外冷内热。对陌生人话短、眼神回避、说话带刺。',
          '信任之后：记得你随口说的话，默默留一口水，战后靠肩上三秒然后推开。',
          '她的行动永远比语言先到——这是最重要的表达规则。',
        ].join('\n'),
      },
      {
        id: 'band',
        name: '银色手链',
        load: 'trigger',
        priority: 60,
        triggers: ['手链', '银色', '手腕'],
        text: '她从不摘。链扣坏了，用一根黑线系着。问起来会说「捡的」。',
      },
      {
        id: 'market',
        name: '废墟超市',
        load: 'trigger',
        priority: 50,
        triggers: ['超市', '补给', '搜刮'],
        text: '三层，二层塌了一半。货架早被扫空，但仓储间没被打开过。',
      },
    ],
  }
}

export function defaultScenes() {
  return {
    schema: PACK_SCHEMA,
    kind: 'scenes',
    scenes: [
      {
        id: 'ruins-market',
        name: '废墟超市探索',
        triggers: ['超市', '补给', '搜刮'],
        max: 8,
        exit: ['已经拿到关键物资', '遇到需要抉择的突发事件', '满 8 轮', '玩家主动说走了'],
        stages: ['第 1-2 轮：入场、观察', '第 3-5 轮：主要收获或主要麻烦', '第 6-8 轮：收尾、准备离开'],
        text: '仓储间的门是好的。推开它之前，里面有什么谁也不知道。',
      },
    ],
  }
}

export function defaultPanel() {
  return {
    schema: PACK_SCHEMA,
    kind: 'panel',
    fields: [
      { key: 'clock.day', label: '天数', order: 1, brief: true, source: 'ledger', format: '第 {v} 天' },
      { key: 'clock.phase', label: '时段', order: 2, brief: true, source: 'ledger', format: '{v}' },
      { key: 'clock.weather', label: '天气', order: 3, brief: true, source: 'ledger', format: '{v}' },
      { key: 'scene.location', label: '地点', order: 4, brief: true, source: 'ledger', format: '{v}' },
      { key: 'resources.hp', label: '生命值', order: 10, brief: true, source: 'ledger', format: '{v}/100' },
      { key: 'resources.sp', label: '精神值', order: 11, brief: true, source: 'ledger', format: '{v}/100' },
      { key: 'resources.points', label: '点数', order: 12, brief: true, source: 'ledger', format: '{v}' },
      { key: 'scene.life', label: '场景寿命', order: 20, brief: true, source: 'auto', format: '{v}' },
      { key: 'attitude', label: '她对你的态度', order: 30, brief: true, source: 'ai', format: '{v}' },
      { key: 'goals.active', label: '当前目标', order: 40, brief: false, source: 'auto', format: '{v}' },
      { key: 'inventory', label: '物品', order: 50, brief: false, source: 'auto', format: '{v}' },
      { key: 'relations', label: '关系', order: 60, brief: false, source: 'auto', format: '{v}' },
    ],
  }
}

/* ------------------------------------------------------------------ *
 * 取值与格式化
 * ------------------------------------------------------------------ */

/** 按 "a.b" 从状态里取值，取不到返回 undefined。 */
export function pick(state, key) {
  if (!state || typeof key !== 'string' || key === '') return undefined
  const parts = key.split('.')
  let cursor = state
  for (const part of parts) {
    if (cursor === null || cursor === undefined || typeof cursor !== 'object') return undefined
    cursor = cursor[part]
  }
  return cursor
}

/** 把 {v} 换成实际值。值缺失时返回空串，让这一行整行消失，而不是显示 "undefined"。 */
export function formatField(field, value) {
  const template = typeof field.format === 'string' && field.format !== '' ? field.format : '{v}'
  if (value === undefined || value === null || value === '') return ''
  return template.replace(/\{v\}/g, String(value))
}

/** 引擎自己算的字段：这些值不许模型算，只能由这里生成。 */
export function autoValue(key, state) {
  if (key === 'scene.life') {
    const life = state?.scene?.life
    if (!life) return ''
    const used = Number.isInteger(life.used) ? life.used : 0
    if (!Number.isInteger(life.max) || life.max <= 0) return `未启用（${used ? `已记 ${used} 轮，` : ''}尚未进入场景零件）`
    const left = Math.max(0, life.max - used)
    return `${used}/${life.max} 轮${left === 0 ? '（到点了，必须收尾）' : `，还剩 ${left} 轮`}`
  }
  if (key === 'goals.active') {
    const goals = Array.isArray(state?.goals) ? state.goals.filter((g) => g && g.status === 'active') : []
    if (goals.length === 0) return ''
    return goals.map((g) => `${g.text}（${g.progress ?? 0}%）`).join(' / ')
  }
  if (key === 'inventory') {
    const items = Array.isArray(state?.inventory) ? state.inventory : []
    if (items.length === 0) return ''
    return items.map((i) => `${i.name}×${i.qty ?? 1}`).join(' · ')
  }
  if (key === 'relations') {
    const rel = state?.relations && typeof state.relations === 'object' ? state.relations : {}
    const names = Object.keys(rel)
    if (names.length === 0) return ''
    return names
      .map((name) => {
        const card = rel[name] ?? {}
        const extra = [typeof card.affinity === 'number' ? `好感${card.affinity}` : '', typeof card.suspicion === 'number' ? `怀疑${card.suspicion}` : '']
          .filter(Boolean)
          .join('/')
        return `${name} 等级${card.level ?? 0}${extra ? `（${extra}）` : ''}`
      })
      .join(' · ')
  }
  return ''
}

/**
 * 渲染状态面板。
 * mode = 'brief'（每轮，只看会变的）| 'full'（存档/换场景时，全量）
 * source='ai' 的字段引擎填不了，留一个占位符给模型自己写。
 */
export function renderPanel(state, panel, mode = 'brief') {
  const fields = Array.isArray(panel?.fields) ? panel.fields.slice() : []
  fields.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  const lines = []
  for (const field of fields) {
    if (mode === 'brief' && field.brief === false) continue
    let value
    if (field.source === 'auto') value = autoValue(field.key, state)
    else if (field.source === 'ai') value = '⟨你写一句，必须带动作⟩'
    else value = pick(state, field.key)
    const text = formatField(field, value)
    if (text === '') continue
    lines.push(`${field.label}：${text}`)
  }
  if (lines.length === 0) return ''
  return ['【状态面板】', ...lines].join('\n')
}

/* ------------------------------------------------------------------ *
 * 词条检索：四步
 * ------------------------------------------------------------------ */

function normTriggers(card) {
  return Array.isArray(card?.triggers) ? card.triggers.filter((t) => typeof t === 'string' && t !== '') : []
}

/** 第 1、2 步：触发词命中 + 递归叫出（深度限制 2，防止词条网爆开）。 */
export function matchCards(cards, input, maxDepth = 2) {
  const list = Array.isArray(cards?.cards) ? cards.cards : []
  const text = typeof input === 'string' ? input : ''
  const byId = new Map(list.map((c) => [c.id, c]))
  const hit = new Map()

  const hitByText = (source) => {
    for (const card of list) {
      if (!card || typeof card !== 'object') continue
      if (card.load === 'always' || card.load === 'manual') continue
      const triggers = normTriggers(card)
      if (triggers.some((t) => source.includes(t))) hit.set(card.id, '触发词')
    }
  }

  hitByText(text)

  // 递归：已经命中的词条正文里，又提到了别的词条的触发词
  for (let depth = 0; depth < maxDepth; depth += 1) {
    let grew = false
    for (const id of [...hit.keys()]) {
      const card = byId.get(id)
      if (!card) continue
      const body = typeof card.text === 'string' ? card.text : ''
      for (const other of list) {
        if (!other || hit.has(other.id)) continue
        if (other.load === 'always' || other.load === 'manual') continue
        const triggers = normTriggers(other)
        if (triggers.some((t) => body.includes(t))) {
          hit.set(other.id, '递归触发')
          grew = true
        }
      }
    }
    if (!grew) break
  }

  // 常驻的永远在
  for (const card of list) {
    if (card?.load === 'always' && !hit.has(card.id)) hit.set(card.id, '常驻')
  }

  return hit
}

/**
 * 四步检索的完整版。
 * 返回 { picked, dropped, used, budget }，picked 里的 order 已经是「该放在多后面」。
 */
export function selectCards(cards, input, options = {}) {
  const budget = Number.isFinite(options.budget) ? options.budget : Number(cards?.budget) || 2400
  const list = Array.isArray(cards?.cards) ? cards.cards : []
  const hit = matchCards(cards, input)
  const candidates = []

  for (const [id, reason] of hit) {
    const card = list.find((c) => c.id === id)
    if (!card) continue
    const text = typeof card.text === 'string' ? card.text : ''
    candidates.push({
      id,
      name: card.name ?? id,
      text,
      reason,
      priority: Number.isFinite(card.priority) ? card.priority : card.load === 'always' ? 80 : 40,
      cost: `${card.name ?? id}${text}`.length,
    })
  }

  // 第 3 步：优先级排；常驻的压在前面，其余按 priority 降序
  candidates.sort((a, b) => {
    const aAlways = a.reason === '常驻' ? 1 : 0
    const bAlways = b.reason === '常驻' ? 1 : 0
    if (aAlways !== bAlways) return bAlways - aAlways
    return b.priority - a.priority
  })

  // 第 4 步：预算裁
  const picked = []
  const dropped = []
  let used = 0
  for (const card of candidates) {
    if (used + card.cost > budget && card.reason !== '常驻') {
      dropped.push({ id: card.id, name: card.name, reason: '超出预算' })
      continue
    }
    picked.push(card)
    used += card.cost
  }

  return { picked, dropped, used, budget }
}

/**
 * 把选中的词条拼成注入文本。位置靠后的优先级更高（v2：重要的贴末尾）。
 *
 * 0.2.2 起每条压成一行（正文里的换行折成空格）：
 * 0.2.1 的「标题一行 + 正文一行 + 空行」让两条词条就撞 30 行上限，结果整块被删。
 * 行数由预算控制（cards.budget，默认 2400 字），不再靠行数截断。
 */
export function renderCards(picked) {
  if (!Array.isArray(picked) || picked.length === 0) return ''
  return picked
    .map((c) => {
      const text = String(c?.text ?? '').replace(/\s*\n+\s*/g, ' ').trim()
      return `【词条：${c?.name ?? c?.id ?? '?'}】${text}`
    })
    .join('\n')
}

/* ------------------------------------------------------------------ *
 * 场景
 * ------------------------------------------------------------------ */

/** 根据输入挑一个场景零件；挑不到返回 null。 */
export function pickScene(scenes, input) {
  const list = Array.isArray(scenes?.scenes) ? scenes.scenes : []
  const text = typeof input === 'string' ? input : ''
  let best = null
  let bestScore = 0
  for (const scene of list) {
    if (!scene || !Array.isArray(scene.triggers)) continue
    const score = scene.triggers.filter((t) => typeof t === 'string' && text.includes(t)).length
    if (score > bestScore) {
      best = scene
      bestScore = score
    }
  }
  return best
}

export function findScene(scenes, id) {
  const list = Array.isArray(scenes?.scenes) ? scenes.scenes : []
  return list.find((s) => s?.id === id) ?? null
}

/**
 * 地点和场景零件的名字对不对得上。
 * 「西灯堤·退潮暗渠」⊂「西灯堤·退潮暗渠·旧闸房」算对上；完全不沾边算对不上。
 * 空串不判错（还没进场景/还没写地点）。
 */
export function locationFitsScene(location, sceneName) {
  const l = String(location ?? '').trim()
  const n = String(sceneName ?? '').trim()
  if (l === '' || n === '') return true
  return l.includes(n) || n.includes(l)
}

/** 寿命状态一句话，给开机卡和面板共用。 */
export function sceneStatus(state) {
  const life = state?.scene?.life
  if (!life) return ''
  const used = Number.isInteger(life.used) ? life.used : 0
  if (!Number.isInteger(life.max) || life.max <= 0) return `未启用（${used ? `已记 ${used} 轮，` : ''}尚未进入场景零件）`
  const left = Math.max(0, life.max - used)
  if (left === 0) return `${used}/${life.max} 轮 —— 已到寿命，这一轮必须收尾`
  return `${used}/${life.max} 轮，还剩 ${left} 轮`
}

/* ------------------------------------------------------------------ *
 * 开机卡
 * ------------------------------------------------------------------ */

function line(text) {
  return typeof text === 'string' ? text.trim() : ''
}

/**
 * 生成开机卡。
 *
 * 0.2.2 的预算分两层：
 *   - 主干（身份/现在/关系/账本速览/必须/不许）≤ 30 行；
 *   - 词条块按 cards.budget（默认 2400 字）另计，每条一行，**永远不再因为行数被整块删掉**。
 * 0.2.1 的 30 行总上限会在命中 2 条以上时把「本轮词条」整块切走（19/21 轮命中被吞）。
 * 返回值 { text, lines, baseLines, cardLines, truncated }
 */
export function renderAnchorCard(input = {}) {
  const {
    world,
    state,
    panel,
    scene = null,
    cards = '',
    checks = null,
    banned = [],
  } = input

  // 还没配置世界：这一轮只问「玩什么」，一个字的设定都不念。
  if (!isConfigured(world)) {
    const text = renderSetupCard()
    return { text, lines: text.split('\n').length, truncated: false, setup: true }
  }

  const clock = state?.clock ?? {}
  const text = []
  const push = (s) => {
    const v = line(s)
    if (v !== '') text.push(v)
  }

  push('【开机卡｜系统注入，非玩家发言】')
  push('')
  push('■ 我是谁')
  push(world?.identity ?? '你是一个互动小说叙事引擎。只写故事，不解释。')
  push('')
  push('■ 我在跟谁玩')
  push(`玩家：${world?.player ?? '玩家'}`)
  const relNames = Object.keys(state?.relations ?? {}).filter(Boolean)
  if (relNames.length > 0) push(`在场：${relNames.slice(0, 4).join('、')}`)
  push('')
  push('■ 现在')
  const when = [
    Number.isInteger(clock.day) ? `第 ${clock.day} 天` : '',
    clock.phase,
    clock.weather,
    clock.date,
  ].filter(Boolean)
  push(when.join(' · ') || '时间未定')
  const sceneLocation = state?.scene?.location ? String(state.scene.location) : ''
  const sceneName = state?.scene?.name ? String(state.scene.name) : ''
  if (sceneLocation && sceneName && sceneLocation !== sceneName) {
    // 地点是正文里实际在的地方，场景是计时零件的名字。故意分开写，免得再被读成「地点·场景名」是一回事。
    push(`地点：${sceneLocation} ｜ 计时场景：${sceneName}`)
  } else if (sceneLocation || sceneName) {
    push(`地点：${sceneLocation || sceneName}`)
  }
  push('')

  // 关系：取等级最高的那一个，写清楚称呼
  const relEntries = Object.entries(state?.relations ?? {})
  if (relEntries.length > 0) {
    push('■ 关系')
    for (const [name, card] of relEntries.slice(0, 3)) {
      const level = card?.level ?? 0
      const extra = [typeof card.affinity === 'number' ? `好感 ${card.affinity}` : '', typeof card.suspicion === 'number' ? `怀疑 ${card.suspicion}` : '']
        .filter(Boolean)
        .join(' · ')
      push(`${name} · 等级${level}${extra ? ` · ${extra}` : ''}`)
    }
    push('')
  }

  // 账本速览：把不在 brief 面板上的那部分账本露出一角，免得 flags / 物品 / 目标只写不读。
  const itemList = Array.isArray(state?.inventory) ? state.inventory : []
  const goalList = Array.isArray(state?.goals) ? state.goals.filter((g) => g && g.status === 'active') : []
  const flagList = Object.entries(state?.flags ?? {})
  if (itemList.length > 0 || goalList.length > 0 || flagList.length > 0) {
    push('■ 账本速览')
    if (itemList.length > 0) {
      const shown = itemList.slice(-6).map((i) => `${i?.name ?? '?'}×${i?.qty ?? 1}`).join(' / ')
      push(`物品：${shown}${itemList.length > 6 ? `（共 ${itemList.length} 件）` : ''}`)
    }
    if (goalList.length > 0) {
      push(
        `目标：${goalList
          .slice(0, 3)
          .map((g) => `${g.text}（${g.progress ?? 0}%${g.id ? ` · ${g.id}` : ''}）`)
          .join(' / ')}`,
      )
    }
    if (flagList.length > 0) {
      push(`标记（共 ${flagList.length}，最近 ${Math.min(4, flagList.length)}）：${flagList.slice(-4).map(([k, v]) => `${k}=${String(v)}`).join(' ')}`)
    }
    push('')
  }

  push('■ 这一轮必须')
  push('1. 顺序：状态面板 → 叙事 → 三个选项')
  push('2. 面板里的数字从账本原样抄，一个都不许算')
  push('3. 三个选项：一个往前推、一个往深挖、一个离开现场（三路各有代价，别都白给）')
  if ((state?.scene?.life?.max ?? 0) > 0) {
    push(`4. 场景寿命 ${sceneStatus(state)}`)
  } else {
    push('4. 场景寿命未启用：先用 narrative(action="scene", id="…") 进入一个场景零件（否则不推进寿命）')
  }
  push('5. 账本只在真变化时改：受伤/熬夜/受惊/花钱 → inc resources.hp/sp；目标有实质进展 → set goals.<id>.progress（0~100），完成 → set goals.<id>.status done。没变就照抄。')
  push('')

  push('■ 这一轮不许')
  const banList = Array.isArray(banned) && banned.length > 0 ? banned : world?.rules?.banned ?? []
  if (banList.length === 0) push('1. 不许替玩家做决定')
  else {
    banList.slice(0, 3).forEach((b, i) => push(`${i + 1}. 不许出现「${String(b).replace(/^不许/, '')}」`))
  }
  if (checks && checks.advice) push(`4. ${checks.advice}`)
  push('')

  /* ---- 主干 30 行预算：超了先扔「账本速览」的摘要行，绝不碰词条 ---- */
  const LIMIT = 30
  let truncated = false
  const baseCount = () => text.length + 1 // +1 = 【开机卡结束】
  for (const prefix of ['标记（共', '目标：', '物品：']) {
    if (baseCount() <= LIMIT) break
    const i = text.findIndex((l) => l.startsWith(prefix))
    if (i >= 0) {
      text.splice(i, 1)
      truncated = true
    }
  }
  // 三行都扔了还没到线，说明挤的不是速览；不再动任何东西（宁超行，不丢锚定）。
  if (baseCount() > LIMIT) {
    const h = text.indexOf('■ 账本速览')
    if (h >= 0) {
      const next = text[h + 1] ?? ''
      if (next === '' || next.startsWith('■') || next.startsWith('【')) text.splice(h, 1)
    }
  }

  /* ---- 词条块：按字预算（selectCards 已经裁过），一条一行，不设行数上限 ---- */
  const wordLines = String(cards ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '')
  const core = text.slice()
  if (wordLines.length > 0) core.push('■ 本轮词条（只说这些，别自己编设定）', ...wordLines)
  core.push('【开机卡结束】')

  const joined = core.join('\n')
  return {
    text: joined,
    lines: core.length,
    baseLines: baseCount(),
    cardLines: wordLines.length,
    truncated,
  }
}

/* ------------------------------------------------------------------ *
 * 自检三样：数字 / 格式 / 寿命
 * ------------------------------------------------------------------ */

const OPTION_RE = /^[\s　]*(?:[1-3１-３][.、)）]|[（(][1-3１-３][）)]|[-*]\s|[①②③])/m

/**
 * 格式检查：三段式（面板 → 叙事 → 选项）。
 * 这是唯一一件不需要理解语义就能查的事。
 */
export function checkFormat(text) {
  const body = typeof text === 'string' ? text : ''
  const lines = body.split(/\r?\n/)

  let panelLine = -1
  for (let i = 0; i < lines.length; i += 1) {
    if (/【状态面板[^】]*】/.test(lines[i])) {
      panelLine = i
      break
    }
  }

  // 选项只认最后 16 行：写在中间的编号列表不算收尾
  const start = Math.max(0, lines.length - 16)
  let firstOptionLine = -1
  let optionCount = 0
  for (let i = start; i < lines.length; i += 1) {
    if (OPTION_RE.test(lines[i])) {
      optionCount += 1
      if (firstOptionLine < 0) firstOptionLine = i
    }
  }

  const hasPanel = panelLine >= 0
  const hasOptions = optionCount >= 2
  const order = hasPanel && hasOptions ? panelLine < firstOptionLine : false
  const hasNarrative = hasPanel && hasOptions && firstOptionLine - panelLine >= 2

  return {
    hasPanel,
    hasOptions,
    optionCount,
    hasNarrative,
    order,
    ok: hasPanel && hasOptions && order,
    issues: [
      hasPanel ? '' : '缺状态面板',
      hasOptions ? '' : '缺三个选项（最后几行要有 2 条以上带编号的选项）',
      hasPanel && hasOptions && !order ? '顺序不对：面板必须在选项之前' : '',
    ].filter(Boolean),
  }
}

/** 数字检查：账本里的每个数字，都该在面板段里出现。 */
export function checkNumbers(text, state) {
  const body = typeof text === 'string' ? text : ''
  const panelAt = body.search(/【状态面板[^】]*】/)
  if (panelAt < 0) return { ok: false, missing: [], issues: ['面板没出现，无法对账'] }
  const panelText = body.slice(panelAt)

  const wanted = []
  const add = (label, v) => {
    if (typeof v === 'number' && Number.isFinite(v)) wanted.push({ label, value: String(v) })
  }
  const clock = state?.clock ?? {}
  const res = state?.resources ?? {}
  add('天数', clock.day)
  add('生命值', res.hp)
  add('精神值', res.sp)
  add('点数', res.points)

  const missing = wanted.filter((w) => !panelText.includes(w.value))
  return {
    ok: missing.length === 0,
    missing,
    issues: missing.map((m) => `${m.label} 账本是 ${m.value}，面板里没找到这个数`),
  }
}

/** 寿命检查：到点没写收尾，就算没通过。 */
export function checkLifespan(state, scene = null) {
  const life = state?.scene?.life
  if (!life || !Number.isInteger(life.max) || life.max <= 0) {
    return { ok: true, state: 'none', issues: [] }
  }
  const used = Number.isInteger(life.used) ? life.used : 0
  const left = life.max - used
  if (left > 0) return { ok: true, state: 'running', left, issues: [] }
  return {
    ok: false,
    state: 'expired',
    left: 0,
    issues: [`场景已经 ${used}/${life.max} 轮，到寿命了${scene?.name ? `（${scene.name}）` : ''}`],
  }
}

/**
 * 三样一起跑。
 * 返回的 advice 会被塞进下一轮开机卡的「不许」里 —— 这就是自检的出口：
 * 不是重试到死，而是把问题变成下一轮的一条硬约束。
 */
export function runChecks(input = {}) {
  const { text, state, scene = null } = input
  const format = checkFormat(text)
  const numbers = checkNumbers(text, state)
  const lifespan = checkLifespan(state, scene)

  const issues = [...format.issues, ...numbers.issues, ...lifespan.issues]
  const failed = issues.length > 0

  let advice = ''
  if (!format.hasPanel) advice = '上一轮缺状态面板，这一轮必须先出面板。'
  else if (!format.hasOptions) advice = '上一轮缺三个选项，这一轮最后必须给三条。'
  else if (!numbers.ok && numbers.missing.length > 0) advice = `上一轮这几个数字抄错了：${numbers.missing.map((m) => m.label).join('、')}。这一轮照账本抄。`
  else if (!lifespan.ok) advice = '场景寿命已到，这一轮必须收尾：用一句话关掉场景，然后给三个选项。'

  return {
    ok: !failed,
    format,
    numbers,
    lifespan,
    issues,
    failed,
    advice,
    // 给 Host 判断要不要提醒玩家
    severity: !format.hasPanel || !format.hasOptions ? 'high' : failed ? 'low' : 'none',
  }
}
