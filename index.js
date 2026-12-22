/**
 * 叙事引擎 · Host 半边（0.2）
 *
 * 0.1 是「一个账本 + 一个面板」。0.2 按 0.3 骨架补上四件事：
 *   1. 开机卡：每个 turn 把「我是谁 / 现在 / 必须 / 不许」贴到本轮消息末尾
 *   2. 词条网：四步检索（触发词 → 优先级 → 预算 → 位置），带递归触发
 *   3. 场景寿命：引擎自己推进，到点写进开机卡，不靠模型记得
 *   4. 自检三样：数字 / 格式 / 寿命；不合格不是重试，是变成下一轮的硬约束
 *
 * 主通道是 agent/pre-step（改本轮最后一条用户消息）。
 * 兜底通道是 systemPrompt.section —— pre-step 万一没跑到，至少还有身份和时间。
 */

import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

import {
  ENGINE_VERSION as CORE_ENGINE_VERSION,
  applyOps,
  createState,
  summarize,
  tally,
  validateState,
} from './engine.js'
import { getVersionState, versionStateText } from './version.js'
import {
  PACK_SCHEMA,
  defaultCards,
  defaultPanel,
  defaultScenes,
  defaultWorld,
  findScene,
  isConfigured,
  locationFitsScene,
  renderAnchorCard,
  renderCards,
  renderPanel,
  runChecks,
  sceneStatus,
  selectCards,
} from './packs.js'

export const ENGINE_VERSION = '0.2.2'
const STATE_DIR_NAME = '.narrative'
const PACKAGE_DIR = path.dirname(fileURLToPath(import.meta.url))

export const inject = ['tools']

export function apply(ctx) {
  /* ---------------- 路径 ---------------- */

  let activeDir = ''

  /**
   * 会话属于哪个工作区。
   *
   * 优先读 SessionHeader.cwd —— 这是会话创建时就定死的值，最稳。
   * `workingDirectory.get(session)` 作次选：它要 Session 实例，接口变动时会失效。
   * 两条都拿不到就返回空串，交给 workspaceDir 去兜底。
   */
  const sessionDirOf = (agent) => {
    const session = agent?.session
    if (!session) return ''
    const cwd = session.header?.cwd
    if (typeof cwd === 'string' && cwd !== '') return cwd
    try {
      const wd = ctx.get('workingDirectory')
      if (wd && typeof wd.get === 'function') {
        const dir = wd.get(session)
        if (typeof dir === 'string' && dir !== '') return dir
      }
    } catch {
      /* 服务没挂上或接口变了 */
    }
    return ''
  }

  /**
   * 当前会话选的是哪个 Agent 预设（顶部那个模式选择）。
   * DSH 0.3 有 agentPresets.presetForSession；拿不到时退到会话头里的 agentPreset。
   */
  const presetIdOf = (session) => {
    if (!session) return ''
    try {
      const presets = ctx.get('agentPresets')
      if (presets && typeof presets.presetForSession === 'function') {
        const value = presets.presetForSession(session)
        if (typeof value === 'string' && value !== '') return value
      }
    } catch {
      /* 服务不在或接口变了，走下面的兜底 */
    }
    try {
      const value = session.header?.agentPreset
      if (typeof value === 'string' && value !== '') return value
    } catch {
      /* 读不到会话头就当作不在叙事模式 */
    }
    return ''
  }

  /** 叙事引擎只在「叙事模式」这个 Agent 预设下工作。 */
  const isNarrativeSession = (session) => {
    const id = presetIdOf(session)
    return id === 'narrative' || id === 'preset-narrative'
  }

  const noteDir = (dir) => {
    if (typeof dir === 'string' && dir !== '') activeDir = dir
  }

  const syncDir = (agent) => {
    noteDir(sessionDirOf(agent))
  }

  ctx.on('agent/created', (payload) => {
    if (!isNarrativeSession(payload?.agent?.session)) return
    syncDir(payload?.agent)
  })

  const workspaceDir = () => {
    if (activeDir !== '') return activeDir
    // 插件热更后 activeDir 是空的：先问根会话，再退到部署默认值
    try {
      const agents = ctx.get('agents')
      let candidates = typeof agents?.roots === 'function' ? agents.roots() : []
      // DSH 0.3 没有 roots() 了：退问活着的会话清单，别在读包前掉进部署默认目录
      if ((!Array.isArray(candidates) || candidates.length === 0) && typeof agents?.list === 'function') {
        candidates = agents.list()
      }
      for (const agent of candidates) {
        if (!isNarrativeSession(agent?.session)) continue
        const dir = sessionDirOf(agent)
        if (dir !== '') {
          activeDir = dir
          return dir
        }
      }
    } catch {
      /* 拿不到根会话 */
    }
    try {
      const wd = ctx.get('workingDirectory')
      const fallback = wd?.defaultDirectory
      if (typeof fallback === 'string' && fallback !== '') return fallback
    } catch {
      /* 服务还没挂上 */
    }
    return process.cwd()
  }

  const stateDir = () => path.join(workspaceDir(), STATE_DIR_NAME)
  const stateFile = () => path.join(stateDir(), 'state.json')
  const packsDir = () => path.join(stateDir(), 'packs')
  const savesDir = () => path.join(stateDir(), 'saves')

  /* ---------------- 账本读写 ---------------- */

  function normalize(raw) {
    const base = createState()
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base
    const merged = { ...base, ...raw }
    merged.schema = 'narrative-state/1'
    merged.engine = ENGINE_VERSION
    if (!Number.isInteger(merged.rev) || merged.rev < 0) merged.rev = 0
    for (const key of ['clock', 'scene', 'resources', 'relations', 'flags']) {
      if (!merged[key] || typeof merged[key] !== 'object' || Array.isArray(merged[key])) {
        merged[key] = base[key]
      }
    }
    merged.scene = { ...base.scene, ...merged.scene }
    if (!merged.scene.life || typeof merged.scene.life !== 'object') {
      merged.scene.life = { used: 0, max: 0, exit: '' }
    }
    for (const key of ['inventory', 'goals', 'journal']) {
      if (!Array.isArray(merged[key])) merged[key] = []
    }
    return merged
  }

  function readState() {
    try {
      const text = fs.readFileSync(stateFile(), 'utf8')
      return { state: normalize(JSON.parse(text)), missing: false }
    } catch (e) {
      return { state: createState(), missing: true, error: e?.code }
    }
  }

  function writeState(state) {
    fs.mkdirSync(stateDir(), { recursive: true })
    const target = stateFile()
    const tmp = `${target}.tmp`
    fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    fs.renameSync(tmp, target)
  }

  /* ---------------- 包读写 ---------------- */

  const PACK_NAMES = ['world', 'cards', 'scenes', 'panel']
  const PACK_FACTORY = {
    world: defaultWorld,
    cards: defaultCards,
    scenes: defaultScenes,
    panel: defaultPanel,
  }

  function readPack(name) {
    const file = path.join(packsDir(), `${name}.json`)
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    } catch {
      /* 没写过或坏了，下面释放默认包 */
    }
    const fallback = PACK_FACTORY[name]()
    try {
      fs.mkdirSync(packsDir(), { recursive: true })
      fs.writeFileSync(file, `${JSON.stringify(fallback, null, 2)}\n`, 'utf8')
    } catch {
      /* 落盘失败也照常返回，运行不依赖文件存在 */
    }
    return fallback
  }

  let packCache = { dir: '', at: 0, data: null }

  function loadPacks() {
    const dir = stateDir()
    const now = Date.now()
    if (packCache.dir === dir && packCache.data && now - packCache.at < 1000) return packCache.data
    const data = {}
    for (const name of PACK_NAMES) data[name] = readPack(name)
    packCache = { dir, at: now, data }
    return data
  }

  function writePack(name, content) {
    if (!PACK_NAMES.includes(name)) return false
    fs.mkdirSync(packsDir(), { recursive: true })
    fs.writeFileSync(path.join(packsDir(), `${name}.json`), `${JSON.stringify(content, null, 2)}\n`, 'utf8')
    packCache = { dir: '', at: 0, data: null }
    return true
  }

  /* ---------------- 每轮缓存 ---------------- */

  /** 开机卡的识别标记。既当幂等键，也是「贴没贴上」的判据。 */
  const ANCHOR_MARK = '【开机卡｜系统注入'
  /** 开局问答卡的识别标记。setup 之后应允许再补一张正式开机卡。 */
  const SETUP_MARK = '【开机卡｜开局问答'
  /** 最近一次自检结果，面板和工具都读它。 */
  const lastChecks = new Map()
  /** 最近一次词条命中，面板要显示。 */
  const lastMatch = new Map()
  /**
   * 刚做过 reset / setup / load 的会话：下一步必须重贴一张新卡。
   * 0.2.1 的幂等只看「最后一条玩家消息之后有没有卡」——旧局那张卡会把新局挡住，
   * 导致「重开一局」的 T1 没有新世界必须项，新卡要到 T2 才来。
   */
  const needReanchor = new Map()

  function contentToText(content) {
    if (typeof content === 'string') return content
    if (!Array.isArray(content)) return ''
    return content
      .map((block) => {
        if (!block || typeof block !== 'object') return ''
        if (block.type === 'text' && typeof block.text === 'string') return block.text
        return ''
      })
      .filter(Boolean)
      .join('\n')
  }

  /** 取最近一条 assistant 输出，给自检用。拿不到就返回空串，不抛错。 */
  function lastAssistantText(agent) {
    try {
      const session = agent?.session
      if (!session || typeof session.deriveMessages !== 'function') return ''
      const messages = session.deriveMessages()
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        const message = messages[i]
        if (!message || message.role !== 'assistant') continue
        const text = contentToText(message.content)
        if (text.trim() !== '') return text
      }
    } catch {
      /* 会话还没成形，或接口变了，按没有输出处理 */
    }
    return ''
  }

  /** 这些 user 消息是宿主/插件塞进来的上下文，不是玩家这一轮说的话。 */
  function isDirectPlayerMessage(message) {
    if (!message || message.role !== 'user') return false
    const kind = message?.source?.kind
    if (typeof kind === 'string') {
      if (kind === 'runtime-context' || kind === 'time-context' || kind === 'skill-catalog') return false
      if (kind.startsWith('plugin:')) return false
    }
    return true
  }

  function userInputOf(messages) {
    if (!Array.isArray(messages)) return ''
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i]
      if (!isDirectPlayerMessage(message)) continue
      const text = contentToText(message.content)
      if (text.trim() !== '') return text
    }
    return ''
  }

  /**
   * 从历史末尾往前找：这条玩家消息之后，本插件已经贴过哪种开机卡？
   * - 'configured'：已贴正式卡，本回合不用再贴
   * - 'setup'：只贴过开局问答卡；setup 已完成后可以补一张正式卡
   * - ''：这条玩家消息之后还没有卡
   *
   * 不再用「当前 step 的 merged 里有没有卡」当幂等键：工具续步时 merged 里没有上一步的卡，
   * 才会导致每个 step 都重贴一遍。只看「最近一条玩家消息之后有没有卡」，一轮才贴一次。
   */
  function anchorPresence(messages) {
    if (!Array.isArray(messages)) return ''
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i]
      if (!message) continue
      const text = contentToText(message.content)
      if (text.includes(ANCHOR_MARK)) return 'configured'
      if (text.includes(SETUP_MARK)) return 'setup'
      if (isDirectPlayerMessage(message)) return ''
    }
    return ''
  }

  /** 已提交历史 + 本步待裁决的 messages，按 id 去重，给幂等判断和「之前有没有面板」用。 */
  function historyMessages(agent, merged) {
    let list = []
    try {
      const session = agent?.session
      if (session && typeof session.deriveMessages === 'function') {
        const derived = session.deriveMessages()
        if (Array.isArray(derived)) list = derived.slice()
      }
    } catch {
      /* 拿不到已提交历史就退到 merged */
    }
    const seen = new Set(list.map((m) => m?.id).filter(Boolean))
    for (const message of merged) {
      if (!message) continue
      if (message.id && seen.has(message.id)) continue
      if (list.includes(message)) continue
      list.push(message)
      if (message.id) seen.add(message.id)
    }
    return list
  }

  /* ---------------- 自动推进场景寿命 ---------------- */

  function advanceSceneLife(state, turn) {
    const life = state?.scene?.life
    if (!life || !Number.isInteger(life.max) || life.max <= 0) return state
    const used = Number.isInteger(life.used) ? life.used : 0
    if (used >= life.max) return state
    const next = { ...state, scene: { ...state.scene, life: { ...life, used: used + 1 } } }
    next.rev = Number.isInteger(state.rev) ? state.rev + 1 : 1
    next.updatedAt = new Date().toISOString()
    writeState(next)
    return next
  }

  /* ---------------- 主通道：pre-step 注入 ---------------- */

  ctx.on('agent/pre-step', async (payload, next) => {
    // 先让宿主算出这一步的裁决，再只替换「消息」这一项。
    const base = await next()

    try {
      const agent = payload?.agent
      if (!isNarrativeSession(agent?.session)) return base
      syncDir(agent)
      const sessionId = String(agent?.session?.header?.id ?? agent?.id ?? '')
      if (sessionId === '') return base

      // base.messages 不一定等于 payload.messages（实测会话第一步是空的），两边合起来去重。
      const merged = []
      if (base && Array.isArray(base.messages)) merged.push(...base.messages)
      if (Array.isArray(payload?.messages)) {
        for (const message of payload.messages) if (!merged.includes(message)) merged.push(message)
      }

      const history = historyMessages(agent, merged)
      const packs = loadPacks()
      const configured = isConfigured(packs.world)

      // 幂等键 = 「最近一条玩家消息之后，本插件贴过哪种卡」，不是「当前 step 的 merged 里有没有卡」。
      // 同一回合的工具续步不再重复贴卡；setup 完成后，允许把开局问答卡换成一张正式开机卡。
      const presence = anchorPresence(history)
      // reset / setup / load 刚换过账本或世界：历史里那张旧卡不能再当「本轮已贴」，
      // 必须马上补一张对新状态的新卡（只补一次，补完就把标记消费掉）。
      const forced = needReanchor.get(sessionId) === true
      if (!forced && (configured ? presence === 'configured' : presence === 'setup')) return base
      if (forced) needReanchor.delete(sessionId)

      const input = userInputOf(history)
      let { state } = readState()

      // 没配置过世界：不推进寿命、不检索词条、不跑自检。
      // 这一轮唯一的任务是问玩家想玩什么，任何「设定」都不许出现。
      if (configured) state = advanceSceneLife(state)

      const scenePack = configured && state.scene?.id ? findScene(packs.scenes, state.scene.id) : null
      const selection = configured ? selectCards(packs.cards, input) : { picked: [], dropped: [], used: 0, budget: 0 }
      const previous = lastAssistantText(agent)
      // 自检只在「新一轮的开头、对上一轮终稿」时跑：此刻账本还没被本回合的 apply 改动。
      // 上一轮之前从未产出过【状态面板】（setup 刚完成、上一条还是开局问候）时跳过，避免cold-start 误报。
      const hasPriorPanel = history.some((m) => m?.role === 'assistant' && contentToText(m.content).includes('【状态面板】'))
      // forced（刚 reset/setup/load）时上一轮正文说的还是旧局，不能拿来对新账本，自检直接跳过。
      const checks = forced || !configured || previous.trim() === '' || !hasPriorPanel ? null : runChecks({ text: previous, state, scene: scenePack })

      const card = renderAnchorCard({
        world: packs.world,
        state,
        panel: packs.panel,
        scene: scenePack,
        cards: renderCards(selection.picked),
        checks,
        banned: packs.world?.rules?.banned,
      })

      if (checks) lastChecks.set(sessionId, checks)
      else lastChecks.delete(sessionId)
      lastMatch.set(sessionId, {
        picked: selection.picked.map((c) => ({ id: c.id, name: c.name, reason: c.reason })),
        dropped: selection.dropped,
        used: selection.used,
        budget: selection.budget,
        // 0.2.2：把开机卡的行数账透出去，下一次再出「词条被吞」能一眼看见
        truncated: card.truncated,
        lines: card.lines,
        baseLines: card.baseLines,
        cardLines: card.cardLines,
      })

      // 追加一条独立消息，绝不去改宿主那几条（它们是冻结的，改了也静默不生效）。
      merged.push({
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: card.text }],
        source: { kind: 'plugin:narrative-engine', plugin: 'narrative-engine' },
      })

      if (base && typeof base === 'object') return { ...base, messages: merged }
      return { kind: 'enter', messages: merged }
    } catch {
      /* 贴不上就退回原裁决，兜底锚定还在系统提示里 */
      return base
    }
  })

  /* ---------------- 兜底通道：系统提示 ---------------- */

  const PROTOCOL = [
    `【叙事引擎 v${ENGINE_VERSION}】`,
    '这是一个程序持有账本的叙事环境。七条规则：',
    '1. 每轮输出顺序固定：状态面板 → 叙事 → 三个选项。面板数字从账本原样抄，不许算。',
    '2. 世界推进用 narrative(action="apply") 提交变更单据，只写变化的那几项；被拒就按错误改单据。',
    '3. 词条、场景寿命、面板字段都由引擎给，不要自己新增设定或改字段顺序。',
    '4. 场景寿命按玩家回合自动 +1：不要用 apply 写 scene.id / scene.name / scene.life.*；换场景用 narrative(action="scene", id="…")（可带 location），到点必须收尾。',
    '5. apply 成功回执已带最新可抄面板，通常不必再 read；要核对账本用 narrative(action="read")（默认带物品/关系/最近标记/日志摘要，detail:"full" 看全量）。交付/消耗物品用 apply 的 consume。',
    '6. 资源/目标只在剧情真变了才改：受伤、熬夜、受惊、花钱 → apply 用 inc 改 resources.hp/sp/…；目标有实质进展 → set goals.<id>.progress（0~100），完成 → set goals.<id>.status done。没有变化就照抄，别为了动面板硬编。',
    '7. 写错了能改：journal 错字用 set journal.<seq>.text（seq 是 #n），目标文本用 set goals.<id>.text；新条目仍然只能 push。',
  ].join('\n')

  try {
    ctx.inject(['systemPrompt'], (spCtx) => {
      const sp = spCtx?.systemPrompt
      if (!sp || typeof sp.section !== 'function') return
      spCtx.effect(() =>
        sp.section({
          name: 'narrative-protocol',
          order: 10400,
          // 未配置世界时，这段协议必须换成开局说明 ——
          // 否则「顺序固定：面板 → 叙事 → 选项」会和「先别写故事」直接打架。
          text: (context) => {
            try {
              if (!isNarrativeSession(context?.session)) return ''
              if (!isConfigured(loadPacks().world)) {
                return [
                  `【叙事引擎 v${ENGINE_VERSION} · 待开局】`,
                  '这一局还没配置过。你现在只做一件事：问玩家想玩什么（世界 / 你是谁 / 身边那个人 / 基调）。',
                  '不要写故事，不要出状态面板，不要给选项。等玩家答完，用 narrative(action="setup") 写入世界包。',
                ].join('\n')
              }
            } catch {
              /* 读包失败就退回通用协议 */
            }
            return PROTOCOL
          },
        }),
      )
      spCtx.effect(() =>
        sp.section({
          name: 'narrative-state',
          order: 10410,
          // 兜底锚定：万一本轮的开机卡没贴进消息（消息被冻结、pre-step 没跑到），
          // 这一段至少保住身份、时间、场景寿命和三段式顺序。刻意做短，别跟主通道抢预算。
          text: (context) => {
            try {
              if (!isNarrativeSession(context?.session)) return ''
              const packs = loadPacks()
              if (!isConfigured(packs.world)) {
                return '【锚定（兜底）】\n这一局还没配置过世界。先问玩家四件事：世界 / 你是谁 / 身边那个人 / 基调，别写故事。'
              }
              const { state } = readState()
              const clock = state.clock ?? {}
              const when = [
                Number.isInteger(clock.day) ? `第 ${clock.day} 天` : '',
                clock.phase,
                clock.weather,
                clock.date,
              ].filter(Boolean).join(' · ')
              const where = [state.scene?.location, state.scene?.name].filter(Boolean).join(' · ')
              const life = sceneStatus(state)
              return [
                '【锚定（兜底）】',
                packs.world?.identity ?? '',
                when || where ? `现在：${[when, where].filter(Boolean).join(' · ')}` : '',
                life ? `场景寿命：${life}` : '',
                '这轮顺序：状态面板 → 叙事 → 三个选项；面板数字照账本原样抄。',
              ].filter(Boolean).join('\n')
            } catch {
              return ''
            }
          },
        }),
      )
    })
  } catch {
    /* 没有 systemPrompt 也不影响 pre-step 主通道 */
  }

  /* ---------------- 工具 ---------------- */

  const result = (text, extra = {}) => ({ ok: extra.ok !== false, text, ...extra })

  /** package.json / 运行时 / 内核 / locale 标题是否说的是同一个版本。 */
  function currentVersionState() {
    return getVersionState({ packageDir: PACKAGE_DIR, runtimeVersion: ENGINE_VERSION, coreVersion: CORE_ENGINE_VERSION })
  }

  function doVersion() {
    const v = currentVersionState()
    return result(versionStateText(v), { ok: v.ok, version: v })
  }

  function issuesText(issues) {
    if (!Array.isArray(issues) || issues.length === 0) return ''
    return issues.map((i) => `- [${i.level}] ${i.path}: ${i.message}`).join('\n')
  }

  /**
   * 账本里「brief 面板上看不见」的那部分：物品 / 目标 / 关系 / 标记 / 日志。
   * 默认只回最近 8 个标记 + 最近 1 条日志，detail='full' 才全量回。
   */
  function ledgerDigestLines(state, detail = 'brief') {
    const full = detail === 'full'
    const lines = []
    const items = Array.isArray(state.inventory) ? state.inventory : []
    if (items.length > 0) {
      const shown = full ? items : items.slice(-8)
      lines.push(
        `物品（${items.length}）：${shown.map((i) => `${i?.name ?? '?'}×${i?.qty ?? 1}`).join(' / ')}${!full && items.length > shown.length ? ' …' : ''}`,
      )
    }
    const goals = Array.isArray(state.goals) ? state.goals : []
    if (goals.length > 0) {
      const shown = full ? goals : goals.slice(-5)
      lines.push(
        `目标（${goals.length}）：${shown
          .map((g) => `${g?.text ?? '?'}[${g?.status ?? 'active'}${g?.progress !== undefined ? ` ${g.progress}%` : ''}${g?.id ? ` ${g.id}` : ''}]`)
          .join('；')}`,
      )
    }
    const rels = Object.entries(state.relations ?? {})
    if (rels.length > 0) {
      lines.push(
        `关系：${rels
          .slice(0, 8)
          .map(([name, c]) => {
            const extra = [typeof c?.affinity === 'number' ? `好感${c.affinity}` : '', typeof c?.suspicion === 'number' ? `怀疑${c.suspicion}` : '']
              .filter(Boolean)
              .join('/')
            return `${name} 等级${c?.level ?? 0}${extra ? `(${extra})` : ''}`
          })
          .join('；')}`,
      )
      const notes = rels.map(([name, c]) => (c?.note ? `${name}：${c.note}` : '')).filter(Boolean).slice(-2)
      if (notes.length > 0) lines.push(`上次态度：${notes.join(' / ')}`)
    }
    const flags = Object.entries(state.flags ?? {})
    if (flags.length > 0) {
      const shown = full ? flags : flags.slice(-8)
      lines.push(
        `标记（共 ${flags.length}${full ? '' : `，最近 ${shown.length}`}）：${shown.map(([k, v]) => `${k}=${String(v)}`).join('；')}`,
      )
    }
    const journal = Array.isArray(state.journal) ? state.journal : []
    if (journal.length > 0) {
      const shown = full ? journal : journal.slice(-1)
      lines.push(`日志（${journal.length} 条${full ? '' : '，最近 1 条'}）：${shown.map((j) => `#${j?.seq ?? '?'} ${j?.text ?? ''}`).join(' / ')}`)
    }
    return lines
  }

  /** 读状态、apply 成功回执共用同一份读本：面板数 + rev + 账本速览。 */
  function readoutText(state, packs, detail = 'brief') {
    const lines = [renderPanel(state, packs.panel, detail === 'full' ? 'full' : 'brief') || summarize(state), `rev=${state.rev}`]
    lines.push(...ledgerDigestLines(state, detail))
    return lines.join('\n')
  }

  function doRead(args) {
    const packs = loadPacks()
    const { state } = readState()
    const issues = validateState(state)
    const detail = args?.detail === 'full' ? 'full' : 'brief'
    const lines = [readoutText(state, packs, detail)]
    const errs = issues.filter((i) => i.level === 'error')
    if (errs.length) lines.push(`校验：${errs.length} 个 error`, issuesText(errs))
    return result(lines.join('\n'), { state, issues })
  }

  function doApply(args) {
    const ops = args?.ops
    const { state: current } = readState()
    const outcome = applyOps(current, ops, {
      note: typeof args?.note === 'string' ? args.note : '',
      now: new Date().toISOString(),
    })
    if (!outcome.ok) {
      const lines = [
        '单据被拒绝，状态没有改动。',
        issuesText(outcome.issues.filter((i) => i.level === 'error')),
        `当前仍是 rev=${current.rev}：${summarize(current)}`,
      ]
      return result(lines.filter(Boolean).join('\n'), { ok: false, state: current, issues: outcome.issues, rejected: true })
    }
    writeState(outcome.state)
    packCache = { dir: '', at: 0, data: null }
    const lines = [
      `已落盘 rev=${outcome.state.rev}（下面就是最新面板，可直接照抄；不必再 read）`,
      readoutText(outcome.state, loadPacks(), 'brief'),
    ]
    const warns = outcome.issues.filter((i) => i.level === 'warn')
    if (!locationFitsScene(outcome.state?.scene?.location, outcome.state?.scene?.name)) {
      warns.push({
        level: 'warn',
        path: 'scene.location',
        message:
          `地点「${outcome.state.scene.location}」与计时场景「${outcome.state.scene.name}」的名字对不上：场景寿命仍按后者计。` +
          `换大场景请用 narrative(action="scene", id="…", location="…")；只是同一场景里换小地点就继续。`,
      })
    }
    if (warns.length) lines.push('提示：', issuesText(warns))
    return result(lines.join('\n'), { ok: true, state: outcome.state, issues: outcome.issues, applied: outcome.applied.length })
  }

  function doValidate() {
    const { state } = readState()
    const issues = validateState(state)
    const t = tally(issues)
    const head = t.ok ? `校验通过（${t.warns} 个警告）` : `校验未通过：${t.errors} 个错误`
    return result([head, issuesText(issues)].filter(Boolean).join('\n'), { issues, tally: t })
  }

  function doSave(args) {
    const name = typeof args?.name === 'string' ? args.name.trim() : ''
    if (name === '') return result('存档需要一个 name', { ok: false })
    if (!/^[A-Za-z0-9_\-\u4e00-\u9fa5]{1,40}$/.test(name)) return result('存档名只能用中英文、数字、下划线和短横线', { ok: false })
    const { state } = readState()
    fs.mkdirSync(savesDir(), { recursive: true })
    fs.writeFileSync(path.join(savesDir(), `${name}.json`), `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    return result(`已存档「${name}」（rev=${state.rev}）`, { ok: true, name, rev: state.rev })
  }

  function doLoad(args) {
    const name = typeof args?.name === 'string' ? args.name.trim() : ''
    if (name === '') return result('读档需要一个 name', { ok: false })
    if (!/^[A-Za-z0-9_\-\u4e00-\u9fa5]{1,40}$/.test(name)) return result('存档名不合法', { ok: false })
    let loaded
    try {
      loaded = normalize(JSON.parse(fs.readFileSync(path.join(savesDir(), `${name}.json`), 'utf8')))
    } catch {
      return result(`找不到存档「${name}」`, { ok: false })
    }
    const { state: current } = readState()
    fs.mkdirSync(savesDir(), { recursive: true })
    fs.writeFileSync(path.join(savesDir(), `_auto-${Date.now()}.json`), `${JSON.stringify(current, null, 2)}\n`, 'utf8')
    writeState(loaded)
    return result(`已读档「${name}」\n${renderPanel(loaded, loadPacks().panel, 'brief')}`, { ok: true, name, state: loaded })
  }

  function doList() {
    let names = []
    try {
      names = fs.readdirSync(savesDir()).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5))
    } catch {
      names = []
    }
    const manual = names.filter((n) => !n.startsWith('_auto-'))
    if (manual.length === 0) return result('还没有存档。', { ok: true, saves: [] })
    const rows = manual.map((n) => {
      try {
        const st = normalize(JSON.parse(fs.readFileSync(path.join(savesDir(), `${n}.json`), 'utf8')))
        return `- ${n}（rev=${st.rev}，第 ${st.clock?.day ?? '?'} 天）`
      } catch {
        return `- ${n}（读不出来）`
      }
    })
    return result(`共 ${manual.length} 个存档：\n${rows.join('\n')}`, { ok: true, saves: manual })
  }

  function doReset() {
    const { state: current } = readState()
    fs.mkdirSync(stateDir(), { recursive: true })
    fs.writeFileSync(path.join(stateDir(), 'state.backup.json'), `${JSON.stringify(current, null, 2)}\n`, 'utf8')
    const fresh = createState()
    fresh.engine = ENGINE_VERSION
    writeState(fresh)
    return result(`已重置；旧状态留在 state.backup.json\n${summarize(fresh)}`, { ok: true, state: fresh })
  }

  function doCards(args) {
    const packs = loadPacks()
    const list = Array.isArray(packs.cards?.cards) ? packs.cards.cards : []
    const query = typeof args?.text === 'string' ? args.text : ''
    if (query !== '') {
      const selection = selectCards(packs.cards, query)
      const picked = selection.picked.map((c) => `- ${c.name}（${c.reason}，${c.cost} 字）`).join('\n')
      const dropped = selection.dropped.map((c) => c.name).join('、')
      return result(
        [`命中：\n${picked || '（无）'}`, dropped ? `因预算被裁：${dropped}` : '', `预算 ${selection.used}/${selection.budget} 字`]
          .filter(Boolean)
          .join('\n'),
        { ok: true, picked: selection.picked, dropped: selection.dropped },
      )
    }
    const rows = list.map((c) => `- ${c.name}（${c.load ?? 'trigger'}，优先级 ${c.priority ?? '-'}，触发词 ${(c.triggers ?? []).join('/') || '无'}）`)
    return result(`共 ${list.length} 个词条：\n${rows.join('\n')}`, { ok: true, count: list.length })
  }

  function doScene(args) {
    const packs = loadPacks()
    const id = typeof args?.id === 'string' ? args.id : typeof args?.text === 'string' ? args.text : ''
    const { state } = readState()

    if (id === '') {
      const scenes = Array.isArray(packs.scenes?.scenes) ? packs.scenes.scenes : []
      const rows = scenes.map((s) => `- ${s.name}（${s.id}，寿命 ${s.max} 轮）`)
      return result(`共 ${scenes.length} 个场景零件：\n${rows.join('\n')}\n当前：${sceneStatus(state) || '未进入场景'}`, { ok: true })
    }

    const scene = findScene(packs.scenes, id)
    if (!scene) return result(`找不到场景零件「${id}」（用 narrative(action="scene") 看 id 列表）`, { ok: false })

    // 可选 location：场景零件的名字比较宽时（如「西灯堤·退潮暗渠」），
    // 用这个参数把正文里真正的地点接上，免得「地点 · 场景名」被读成对不上。
    const locIn = typeof args?.location === 'string' ? args.location.trim() : ''
    const location = locIn || scene.name
    const outcome = applyOps(
      state,
      [
        { op: 'set', path: 'scene.id', value: scene.id },
        { op: 'set', path: 'scene.name', value: scene.name },
        { op: 'set', path: 'scene.location', value: location },
        { op: 'set', path: 'scene.life.max', value: scene.max },
        { op: 'set', path: 'scene.life.used', value: 0 },
        { op: 'set', path: 'scene.life.exit', value: (scene.exit ?? []).join(' / ') },
      ],
      { note: `进入场景：${scene.name}`, now: new Date().toISOString(), allowEngineFields: true },
    )
    if (!outcome.ok) return result(`进入场景失败：\n${issuesText(outcome.issues)}`, { ok: false, issues: outcome.issues })
    writeState(outcome.state)
    const mismatch = !locationFitsScene(location, scene.name)
    return result(
      [
        `进入场景「${scene.name}」，寿命 ${scene.max} 轮`,
        `地点：${location}`,
        mismatch ? `注意：地点「${location}」不在场景零件「${scene.name}」的名字里；计时仍按这个场景算。` : '',
        scene.stages ? scene.stages.join('\n') : '',
        `退出条件：${(scene.exit ?? []).join(' / ')}`,
      ]
        .filter(Boolean)
        .join('\n'),
      { ok: true, state: outcome.state },
    )
  }

  function doCheck(args) {
    const text = typeof args?.text === 'string' ? args.text : ''
    if (text.trim() === '') return result('check 需要 text：把本轮打算输出的内容放进来', { ok: false })
    const packs = loadPacks()
    const { state } = readState()
    const scene = state.scene?.id ? findScene(packs.scenes, state.scene.id) : null
    const checks = runChecks({ text, state, scene })
    const lines = [
      checks.ok ? '自检通过' : '自检没通过',
      `格式：面板 ${checks.format.hasPanel ? '✓' : '✗'} · 选项 ${checks.format.hasOptions ? '✓' : '✗'} · 顺序 ${checks.format.order ? '✓' : '✗'}`,
      `数字：${checks.numbers.ok ? '✓' : `缺 ${checks.numbers.missing.map((m) => m.label).join('、')}`}`,
      `寿命：${checks.lifespan.ok ? '✓' : checks.lifespan.state}`,
      checks.advice ? `下一轮约束：${checks.advice}` : '',
    ]
    return result(lines.filter(Boolean).join('\n'), { ok: checks.ok, checks })
  }

  function doSetup(args) {
    const worldIn = args?.world && typeof args.world === 'object' ? args.world : {}
    const title = String(worldIn.title ?? '').trim()
    if (title === '') {
      return result('setup 需要 world.title（这局叫什么），例如「民国谍战 · 上海 1937」', { ok: false })
    }

    const banned =
      Array.isArray(worldIn.banned) && worldIn.banned.length > 0
        ? worldIn.banned.filter((s) => typeof s === 'string' && s.trim() !== '').map((s) => s.trim())
        : ['他平淡地说', '她微微一笑']

    const world = {
      schema: PACK_SCHEMA,
      kind: 'world',
      configured: true,
      title,
      engineName: `${title} 叙事引擎`,
      identity:
        String(worldIn.identity ?? '').trim() ||
        `你是「${title}」的叙事引擎。不是助手，不解释，不建议，不说教。你只输出故事，和故事里的数据。`,
      player: String(worldIn.player ?? '').trim() || '玩家（待补）',
      rules: {
        law: [
          '玩家【】里的话是命令，立刻执行，执行完停下等下一句。',
          '说不清的以新的为准；账本和设定打架，用账本。',
          '以上都不管用，就停下来问玩家。',
        ],
        style: String(worldIn.tone ?? '').trim() || '克制、具体。动作先于台词，对白不加解释性副词。',
        banned,
      },
      start: { day: 1, date: '', phase: '上午', location: '', weather: '' },
    }

    const characters = Array.isArray(args?.characters) ? args.characters : []
    const cards = { schema: PACK_SCHEMA, kind: 'cards', budget: 2400, cards: [] }
    for (const raw of characters) {
      if (!raw || typeof raw !== 'object') continue
      const name = String(raw.name ?? '').trim()
      if (name === '') continue
      const triggers = Array.isArray(raw.triggers)
        ? raw.triggers.filter((t) => typeof t === 'string' && t.trim() !== '').map((t) => t.trim())
        : []
      cards.cards.push({
        id: `char-${cards.cards.length + 1}`,
        name,
        load: cards.cards.length === 0 ? 'always' : 'trigger',
        priority: Math.max(20, 90 - cards.cards.length * 10),
        triggers: triggers.length > 0 ? triggers : [name],
        text: String(raw.text ?? '').trim() || `${name}（设定待补）`,
      })
    }

    const scenesIn = Array.isArray(args?.scenes) ? args.scenes : []
    const scenes = { schema: PACK_SCHEMA, kind: 'scenes', scenes: [] }
    for (const raw of scenesIn) {
      if (!raw || typeof raw !== 'object') continue
      const name = String(raw.name ?? '').trim()
      if (name === '') continue
      const triggers = Array.isArray(raw.triggers)
        ? raw.triggers.filter((t) => typeof t === 'string' && t.trim() !== '')
        : []
      const max = Number.isInteger(raw.max) && raw.max > 0 ? raw.max : 8
      const exit = Array.isArray(raw.exit) ? raw.exit.filter((s) => typeof s === 'string') : [`满 ${max} 轮`]
      scenes.scenes.push({
        id: `scene-${scenes.scenes.length + 1}`,
        name,
        triggers: triggers.length > 0 ? triggers : [name],
        max,
        exit,
        stages: [],
        text: '',
      })
    }

    writePack('world', world)
    writePack('cards', cards)
    writePack('scenes', scenes)

    // 开局要一份干净账本：旧状态先备份，别让上一局的数字流进来
    fs.mkdirSync(stateDir(), { recursive: true })
    const { state: current } = readState()
    fs.writeFileSync(path.join(stateDir(), 'state.backup.json'), `${JSON.stringify(current, null, 2)}\n`, 'utf8')
    const fresh = createState()
    fresh.engine = ENGINE_VERSION
    writeState(fresh)

    // setup 之后自动进入第一个场景零件，把寿命上限/退出条件真正写进账本。
    // 否则 scene.life.max 会一直是 0，所谓「14 轮寿命」只是躺在 scenes.json 里的一句摆设。
    let activatedLine = ''
    const firstScene = scenes.scenes[0]
    if (firstScene) {
      const activated = applyOps(
        fresh,
        [
          { op: 'set', path: 'scene.id', value: firstScene.id },
          { op: 'set', path: 'scene.name', value: firstScene.name },
          { op: 'set', path: 'scene.location', value: firstScene.name },
          { op: 'set', path: 'scene.life.max', value: firstScene.max },
          { op: 'set', path: 'scene.life.used', value: 0 },
          { op: 'set', path: 'scene.life.exit', value: (firstScene.exit ?? []).join(' / ') },
        ],
        { note: `进入场景：${firstScene.name}`, now: new Date().toISOString(), allowEngineFields: true },
      )
      if (activated.ok) {
        writeState(activated.state)
        activatedLine = `已自动进入首个场景「${firstScene.name}」：寿命 ${firstScene.max} 轮，退出条件：${(firstScene.exit ?? []).join(' / ')}`
      } else {
        activatedLine = `首个场景未能激活：${issuesText(activated.issues.filter((i) => i.level === 'error'))}`
      }
    }

    return result(
      [
        `已配置「${title}」`,
        `玩家：${world.player}`,
        `基调：${world.rules.style}`,
        `词条 ${cards.cards.length} 个 · 场景零件 ${scenes.scenes.length} 个`,
        '旧账本已备份到 state.backup.json，新账本从第 1 天开始。',
        activatedLine,
        '现在可以开第一轮了：面板 → 叙事 → 三个选项。',
      ]
        .filter(Boolean)
        .join('\n'),
      { ok: true, configured: true, title },
    )
  }

  function doPacks(args) {
    const packs = loadPacks()
    const name = typeof args?.name === 'string' ? args.name : ''
    if (name !== '' && PACK_NAMES.includes(name)) {
      return result(`【${name}】\n${JSON.stringify(packs[name], null, 2)}`, { ok: true })
    }
    const world = packs.world ?? {}
    const cards = Array.isArray(packs.cards?.cards) ? packs.cards.cards.length : 0
    const scenes = Array.isArray(packs.scenes?.scenes) ? packs.scenes.scenes.length : 0
    const fields = Array.isArray(packs.panel?.fields) ? packs.panel.fields.length : 0
    return result(
      [
        `世界：${world.title ?? '未命名'} · ${world.engineName ?? ''}`,
        `词条 ${cards} 个 · 场景零件 ${scenes} 个 · 面板字段 ${fields} 个`,
        `预算：${packs.cards?.budget ?? '-'} 字`,
        `位置：${packsDir()}`,
      ].join('\n'),
      { ok: true },
    )
  }

  const ACTIONS = ['read', 'apply', 'validate', 'save', 'load', 'list', 'reset', 'setup', 'cards', 'scene', 'check', 'packs', 'version']

  ctx.effect(() =>
    ctx.tools.register({
      name: 'narrative',
      description:
        '叙事引擎的账本与协议接口。账本（时间/地点/资源/关系/目标/物品/日志）是唯一事实源，' +
        '词条、场景寿命、面板字段由引擎提供。' +
        'apply 提交的是「变更单据」而不是完整状态：只写变化的字段，引擎负责计算、校验、落盘；被拒时状态不变。' +
        'read=看面板与账本（默认带物品/关系/最近标记/日志摘要；detail:"full" 看全量）；' +
        'apply 成功回执已带最新可抄面板，通常不必再 read；' +
        'cards=查词条命中；scene=进/看场景零件（按 id 进入）；check=对一段输出跑自检三样；packs=看当前包；' +
        'version=版本检查（package.json / 运行时 / engine.js 内核 / 界面标签是否一致 + DSH 兼容范围）。' +
        '场景寿命由引擎按玩家回合自动推进，apply 不要写 scene.id / scene.name / scene.life.*。' +
        '资源与目标要跟着剧情真改：受伤/熬夜/受惊/花钱 → inc resources.hp/sp；目标进展 → set goals.<id>.progress 或 status（见 ops）。' +
        'setup 一次传齐 world + characters + scenes 即可，id 由引擎自动编号，不用读插件源码。',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ACTIONS,
            description:
              'read 看状态；apply 交单据；validate 只校验；save/load 存档读档（要 name）；list 列存档；' +
              'reset 重置（旧状态自动备份）；cards 列词条或按 text 试命中；scene 列场景或按 id 进入；' +
              'check 对 text 跑自检；packs 看包内容（可带 name）；version 跑版本检查。',
          },
          ops: {
            type: 'array',
            description:
              'apply 专用。每条 {"op":"set|inc|push|consume","path":"…","value":…}。' +
              'set/inc 路径：clock.*、scene.location / scene.summary、' +
              'resources.<字段>、relations.<名字>.<level|affinity|suspicion|note>、flags.<名字>、' +
              'goals.<id>.progress|status|text（inc 只对 progress 有意义）、journal.<seq>.text|day（只 set，用来更正旧日志）。' +
              'scene.id / scene.name / scene.life.* 由引擎管：切场景用 narrative(action="scene", id=…, location=…)，寿命按玩家回合自动 +1，到点必须收尾。' +
              'push 只用于 journal、inventory、goals；consume 只用于 inventory，value 形如 {"name":"…","qty":1}，用来交付/消耗物品。' +
              '账本只在剧情真变了时改：受伤/熬夜/受惊/花钱 → inc resources.hp/sp；目标有实质进展 → set goals.<id>.progress（0~100），完成 → set goals.<id>.status done。',
            items: {
              type: 'object',
              properties: {
                op: { type: 'string', enum: ['set', 'inc', 'push', 'consume'] },
                path: { type: 'string' },
                value: {},
              },
              required: ['op', 'path'],
            },
          },
          note: { type: 'string', description: 'apply 专用，一句话说明这一步发生了什么。' },
          name: { type: 'string', description: 'save/load 的存档名；packs 的包名（world/cards/scenes/panel）。' },
          id: { type: 'string', description: 'scene 专用，场景零件 id。' },
          location: {
            type: 'string',
            description:
              'scene 专用（可选）：进入场景时显示的细分地点。场景名比实际所在宽时（如「西灯堤·退潮暗渠」下的「旧闸房」），传进来；省略就用场景名。',
          },
          text: { type: 'string', description: 'cards 的试命中文本；check 的自检正文。' },
          detail: { type: 'string', enum: ['brief', 'full'], description: 'read 专用：brief（默认，摘要）或 full（全量账本）。' },
          world: {
            type: 'object',
            description:
              'setup 专用。世界包：title（必填，这局叫什么）、identity（引擎自称一句话）、player（玩家是谁）、tone（文风）、banned（禁用表达）。',
            properties: {
              title: { type: 'string' },
              identity: { type: 'string' },
              player: { type: 'string' },
              tone: { type: 'string' },
              banned: { type: 'array', items: { type: 'string' } },
            },
            required: ['title'],
          },
          characters: {
            type: 'array',
            description:
              'setup 专用。角色词条数组：[{name（必填）, triggers（省略=name）, text}]。第一个自动常驻（load=always），其余命中触发词才进。玩家设定里点到的人物都放进来；triggers 要挑有辨识度的词（别用「她」「他」这种会全中的）。',
            
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                triggers: { type: 'array', items: { type: 'string' } },
                text: { type: 'string' },
              },
              required: ['name'],
            },
          },
          scenes: {
            type: 'array',
            description:
              'setup 专用。场景零件数组：[{name（必填）, triggers（省略=name）, max（默认 8 轮）, exit（退出条件数组）}]。第一个场景是开局自动进入的；用 narrative(action="scene", id=…, location=…) 换场。',
            
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                triggers: { type: 'array', items: { type: 'string' } },
                max: { type: 'number' },
                exit: { type: 'array', items: { type: 'string' } },
              },
              required: ['name'],
            },
          },
        },
        required: ['action'],
      },
      output: {
        schema: { type: 'object', properties: {} },
        render(_args, value) {
          const text = value && typeof value === 'object' && typeof value.text === 'string' ? value.text : ''
          if (text !== '') return [{ type: 'text', text }]
          try {
            return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
          } catch {
            return [{ type: 'text', text: String(value) }]
          }
        },
      },
      async execute(args, exec) {
        if (!isNarrativeSession(exec?.agent?.session)) {
          return result('叙事引擎只在「叙事模式」下可用。请先在顶部的模式选择里切到「叙事模式」。', { ok: false })
        }
        syncDir(exec?.agent)
        const action = typeof args?.action === 'string' ? args.action : ''
        const sid = String(exec?.agent?.session?.header?.id ?? exec?.agent?.id ?? '')
        switch (action) {
          case 'read':
            return doRead(args)
          case 'apply':
            return doApply(args)
          case 'validate':
            return doValidate()
          case 'save':
            return doSave(args)
          case 'load': {
            const r = doLoad(args)
            if (r?.ok && sid !== '') needReanchor.set(sid, true)
            return r
          }
          case 'list':
            return doList()
          case 'reset': {
            const r = doReset()
            if (r?.ok && sid !== '') needReanchor.set(sid, true)
            return r
          }
          case 'setup': {
            const r = doSetup(args)
            if (r?.ok && sid !== '') needReanchor.set(sid, true)
            return r
          }
          case 'cards':
            return doCards(args)
          case 'scene':
            return doScene(args)
          case 'check':
            return doCheck(args)
          case 'packs':
            return doPacks(args)
          case 'version':
            return doVersion()
          default:
            return result(`未知 action「${action}」，可用：${ACTIONS.join(' / ')}`, { ok: false })
        }
      },
    }),
  )

  /* ---------------- Web 面板通道 ---------------- */

  ctx.inject(['webServer'], (webCtx) => {
    const server = webCtx.webServer
    if (!server || typeof server.register !== 'function') return

    const fence = (req, res) => {
      try {
        const connection = ctx.get('connection')
        const reject = connection?.requestRejection
        if (typeof reject === 'function') {
          let rejection
          try {
            rejection = reject.call(connection, req)
          } catch {
            rejection = 403
          }
          if (rejection !== undefined) {
            res.writeHead(rejection, { 'content-type': 'text/plain; charset=utf-8' })
            res.end(rejection === 401 ? 'unauthorized' : 'forbidden')
            return true
          }
        }
      } catch {
        /* 栅栏自己出错时不阻断本机访问 */
      }
      return false
    }

    const send = (res, code, payload) => {
      try {
        const body = JSON.stringify(payload)
        res.writeHead(code, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'content-length': Buffer.byteLength(body),
        })
        res.end(body)
      } catch {
        /* 响应已发出 */
      }
    }

    const snapshot = () => {
      const packs = loadPacks()
      const { state, missing } = readState()
      const issues = validateState(state)
      const scene = state.scene?.id ? findScene(packs.scenes, state.scene.id) : null
      return {
        ok: true,
        engine: ENGINE_VERSION,
        versionCheck: currentVersionState(),
        missing,
        rev: state.rev,
        summary: summarize(state),
        tally: tally(issues),
        issues,
        state,
        panel: {
          brief: renderPanel(state, packs.panel, 'brief'),
          full: renderPanel(state, packs.panel, 'full'),
          fields: packs.panel?.fields ?? [],
        },
        scene: scene
          ? { id: scene.id, name: scene.name, status: sceneStatus(state), max: scene.max, exit: scene.exit ?? [], stages: scene.stages ?? [] }
          : { id: state.scene?.id ?? '', name: state.scene?.name ?? '', status: sceneStatus(state) },
        world: {
          title: packs.world?.title ?? '',
          engineName: packs.world?.engineName ?? '',
          configured: isConfigured(packs.world),
        },
        cards: {
          total: Array.isArray(packs.cards?.cards) ? packs.cards.cards.length : 0,
          budget: packs.cards?.budget ?? 0,
        },
        stateDir: stateDir(),
      }
    }

    webCtx.effect(() =>
      server.register({
        kind: 'exact',
        path: '/narrative/state',
        handler: (req, res) => {
          if (fence(req, res)) return
          try {
            const data = snapshot()
            const sessionId = String(new URL(req.url || '/', 'http://localhost').searchParams.get('session') ?? '')
            if (sessionId !== '') {
              data.checks = lastChecks.get(sessionId) ?? null
              data.match = lastMatch.get(sessionId) ?? null
              try {
                const agents = ctx.get('agents')
                const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : undefined
                data.narrativeMode = agent ? isNarrativeSession(agent.session) : false
              } catch {
                data.narrativeMode = false
              }
            }
            send(res, 200, data)
          } catch (e) {
            send(res, 500, { ok: false, error: String(e?.message ?? e) })
          }
        },
      }),
    )

    webCtx.effect(() =>
      server.register({
        kind: 'exact',
        path: '/narrative/version',
        handler: (req, res) => {
          if (fence(req, res)) return
          try {
            send(res, 200, currentVersionState())
          } catch (e) {
            send(res, 500, { ok: false, error: String(e?.message ?? e) })
          }
        },
      }),
    )

    webCtx.effect(() =>
      server.register({
        kind: 'exact',
        path: '/narrative/validate',
        handler: (req, res) => {
          if (fence(req, res)) return
          try {
            const { state } = readState()
            const issues = validateState(state)
            send(res, 200, { ok: true, tally: tally(issues), issues })
          } catch (e) {
            send(res, 500, { ok: false, error: String(e?.message ?? e) })
          }
        },
      }),
    )
  })
}
