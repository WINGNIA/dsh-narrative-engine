/**
 * 叙事引擎 · 纯函数核心（0.1）
 *
 * 设计约束（来自 0.1 的定位）：
 *   1. 这一层不碰文件、不碰网络、不碰时间以外的副作用 —— 只做「把单据算进账本」。
 *   2. 账本是唯一事实源：模型只能提交「变更单据」，不能提交完整状态。
 *   3. 有 error 就整体回滚，绝不留半套状态。
 *
 * 这样做的直接好处：整个核心可以被 node --test 单测覆盖，不需要起 Harness。
 */

export const ENGINE_VERSION = '0.2.2'

/** 状态文件自带的 schema 标记，读旧文件时用来判断是否需要迁移。 */
export const STATE_SCHEMA = 'narrative-state/1'

/** 允许出现在状态根上的键。多出来的键一律报错，避免模型偷偷塞字段。 */
export const TOP_KEYS = [
  'clock',
  'scene',
  'resources',
  'relations',
  'flags',
  'inventory',
  'goals',
  'journal',
]

/** 有固定取值范围的数值字段。不在这张表里的自定义资源只要求是数字。 */
export const LIMITS = {
  hp: [0, 100],
  sp: [0, 100],
  points: [0, 9007199254740991],
  money: [0, 9007199254740991],
  level: [0, 9],
  affinity: [0, 100],
  suspicion: [0, 100],
}

/** 关系卡上允许写的字段。写别的字段视为拼错。 */
const RELATION_FIELDS = new Set(['level', 'affinity', 'suspicion', 'note'])

/** 数组类顶层键，只接受 push，不接受整体 set。 */
const ARRAY_KEYS = new Set(['journal', 'inventory', 'goals'])

const MAX_RELATIONS = 64
const MAX_JOURNAL = 2000
const MAX_ITEMS = 200
const MAX_GOALS = 64

/** 造一份全新状态。overrides 只做浅合并，给测试和 reset 用。 */
export function createState(overrides = {}) {
  return {
    schema: STATE_SCHEMA,
    engine: ENGINE_VERSION,
    rev: 0,
    updatedAt: '',
    clock: { day: 1, date: '', phase: '夜', weather: '' },
    scene: createScene(),
    resources: { hp: 100, sp: 100, points: 0, money: 0 },
    relations: {},
    flags: {},
    inventory: [],
    goals: [],
    journal: [],
    ...overrides,
  }
}

/**
 * 场景槽位。0.2 起 scene 不只是「地点 + 一句话」，还带寿命：
 *   life.used 已用轮数，life.max 上限，life.exit 退出条件（给人看的）。
 * 寿命到了不收尾，就是 v2 说的「叙事黏滞」——不是模型错了，是它不知道有终点。
 */
export function createScene() {
  return {
    id: '',
    name: '',
    location: '',
    summary: '',
    life: { used: 0, max: 0, exit: '' },
  }
}

/** 统一的错误条目。level=error 会让整批单据回滚；warn 只提示。 */
function issue(level, path, message) {
  return { level, path, message }
}

function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function isScalar(v) {
  return v === null || ['string', 'number', 'boolean'].includes(typeof v)
}

function clone(v) {
  return typeof structuredClone === 'function'
    ? structuredClone(v)
    : JSON.parse(JSON.stringify(v))
}

/** 把 "relations.叶卿红.level" 拆成 ['relations','叶卿红','level']。 */
function splitPath(path) {
  if (typeof path !== 'string') return null
  const trimmed = path.trim()
  if (trimmed === '' || trimmed.startsWith('.') || trimmed.endsWith('.')) return null
  const parts = trimmed.split('.')
  if (parts.some((p) => p === '')) return null
  return parts
}

function checkRange(key, value, path, issues) {
  const range = LIMITS[key]
  if (!range) return
  const [min, max] = range
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    issues.push(issue('error', path, `${key} 必须是数字`))
    return
  }
  if (value < min || value > max) {
    issues.push(issue('error', path, `${key} 必须在 ${min}~${max} 之间，收到 ${value}`))
  }
}

/** 关系卡缺省值：新名字第一次出现时自动补齐，省得模型每次写全。 */
function ensureRelation(state, name) {
  if (!isPlainObject(state.relations[name])) {
    state.relations[name] = { level: 0, affinity: 0, suspicion: 0 }
  }
  return state.relations[name]
}

/**
 * 应用一批变更单据。
 *
 * 返回 { ok, state, applied, issues, note }：
 *   ok=false 时 state 一定是入参的原样（整体回滚），applied 记录到出错为止的步骤。
 */
export function applyOps(state, ops, options = {}) {
  const issues = []
  const applied = []
  const note = typeof options.note === 'string' ? options.note : ''

  if (!Array.isArray(ops) || ops.length === 0) {
    return { ok: false, state, applied, issues: [issue('error', 'ops', '单据必须是非空数组')], note }
  }
  if (ops.length > 200) {
    return { ok: false, state, applied, issues: [issue('error', 'ops', `单批最多 200 条，收到 ${ops.length}`)], note }
  }

  const draft = clone(state)

  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i]
    const at = `ops[${i}]`
    if (!isPlainObject(op)) {
      issues.push(issue('error', at, '单条单据必须是对象'))
      break
    }
    const kind = op.op
    const parts = splitPath(op.path)

    if (kind === 'set' || kind === 'inc') {
      // 先单独认一下数组键：指着一整个 journal 说 set，比「路径格式不对」更好懂。
      if (parts && parts.length === 1 && ARRAY_KEYS.has(parts[0])) {
        issues.push(issue('error', `${at}.path`, `${parts[0]} 只能用 push`))
        break
      }
      if (!parts || parts.length < 2) {
        issues.push(issue('error', at, `${kind} 需要形如 "a.b" 的路径`))
        break
      }
      const [root, second, third] = parts
      if (!TOP_KEYS.includes(root)) {
        issues.push(issue('error', `${at}.path`, `不许写顶层键 ${root}`))
        break
      }

      // ---- journal 更正：set journal.<seq>.text / .day ----
      // journal 仍是 append-only；这是唯一允许改旧账的入口，用来洗错字/补课。
      if (root === 'journal') {
        if (kind !== 'set' || parts.length !== 3) {
          issues.push(issue('error', `${at}.path`, 'journal 只能用 push 追加，或用 set journal.<seq>.text 更正一条旧日志'))
          break
        }
        const seq = Number(second)
        if (!Number.isInteger(seq) || seq < 1) {
          issues.push(issue('error', `${at}.path`, 'journal 更正要写日志编号：set journal.<seq>.text，seq 就是日志里的 #n'))
          break
        }
        const entry = draft.journal.find((e) => e && e.seq === seq)
        if (!entry) {
          issues.push(issue('error', `${at}.path`, `没有 seq=${seq} 的日志`))
          break
        }
        if (third === 'text') {
          if (typeof op.value !== 'string' || op.value.trim() === '') {
            issues.push(issue('error', `${at}.value`, 'journal.text 必须是非空字符串'))
            break
          }
          if (op.value.length > 400) issues.push(issue('warn', `${at}.value`, 'journal 条目超过 400 字，考虑压缩'))
          entry.text = op.value
        } else if (third === 'day') {
          if (!Number.isInteger(op.value) || op.value < 1) {
            issues.push(issue('error', `${at}.value`, 'journal.day 必须是 ≥1 的整数'))
            break
          }
          entry.day = op.value
        } else {
          issues.push(issue('error', `${at}.path`, 'journal 只能更正 text 或 day'))
          break
        }
        applied.push(at)
        continue
      }

      // ---- goals 更新：set/inc goals.<id>.progress、set goals.<id>.status / .text ----
      // 0.2.1 只能 push 目标不能动进度，于是 22 轮里 5 个 goal 进度全是 0。
      if (root === 'goals') {
        if (parts.length !== 3) {
          issues.push(issue('error', `${at}.path`, '目标更新写 goals.<id>.progress|status|text；新增目标才用 push goals'))
          break
        }
        const goalKey = second
        let gi = draft.goals.findIndex((g) => g && String(g.id) === goalKey)
        if (gi < 0 && /^\d+$/.test(goalKey)) {
          const n = Number(goalKey)
          if (n >= 1 && n <= draft.goals.length) gi = n - 1
        }
        if (gi < 0) {
          issues.push(issue('error', `${at}.path`, `找不到目标 ${goalKey}（用 read 或回执里看到的 goal id）`))
          break
        }
        const goal = draft.goals[gi]
        if (third === 'progress') {
          if (typeof op.value !== 'number' || !Number.isFinite(op.value)) {
            issues.push(issue('error', `${at}.value`, 'progress 必须是数字'))
            break
          }
          const next = kind === 'inc' ? (typeof goal.progress === 'number' ? goal.progress : 0) + op.value : op.value
          if (next < 0 || next > 100) {
            issues.push(issue('error', `${at}.value`, `progress 必须在 0~100 之间，算出来是 ${next}`))
            break
          }
          goal.progress = next
        } else if (third === 'status') {
          if (kind === 'inc') {
            issues.push(issue('error', at, 'status 只能 set，不能 inc'))
            break
          }
          if (!['active', 'done', 'failed'].includes(op.value)) {
            issues.push(issue('error', `${at}.value`, 'status 只能是 active / done / failed'))
            break
          }
          goal.status = op.value
        } else if (third === 'text') {
          if (kind === 'inc') {
            issues.push(issue('error', at, 'text 只能 set，不能 inc'))
            break
          }
          if (typeof op.value !== 'string' || op.value.trim() === '') {
            issues.push(issue('error', `${at}.value`, 'goal.text 必须是非空字符串'))
            break
          }
          goal.text = op.value
        } else {
          issues.push(issue('error', `${at}.path`, 'goal 字段只能是 progress / status / text'))
          break
        }
        applied.push(at)
        continue
      }

      if (ARRAY_KEYS.has(root)) {
        issues.push(issue('error', `${at}.path`, `${root} 只能用 push`))
        break
      }
      // scene.id / scene.name / scene.life.* 是引擎保留字段：进场、换景、寿命计数都由引擎做。
      // 模型只能改 location / summary 这类内容字段（或者用 narrative(action="scene", id=…) 换场景）。
      if (root === 'scene' && second !== undefined && ['id', 'name', 'life'].includes(second) && !options.allowEngineFields) {
        issues.push(
          issue(
            'error',
            `${at}.path`,
            `scene.${second} 由引擎管理：切换场景请用 narrative(action="scene", id="…")；寿命由引擎按回合推进，不要手动改。`,
          ),
        )
        break
      }

      // ---- resources ----
      if (root === 'resources') {
        if (parts.length !== 2) {
          issues.push(issue('error', `${at}.path`, '资源路径只能是 resources.<字段>'))
          break
        }
        const key = second
        if (kind === 'set') {
          if (typeof op.value !== 'number' || !Number.isFinite(op.value)) {
            issues.push(issue('error', `${at}.value`, '资源值必须是数字'))
            break
          }
          draft.resources[key] = op.value
        } else {
          const current = draft.resources[key]
          if (typeof current !== 'number' || !Number.isFinite(current)) {
            issues.push(issue('error', `${at}.path`, `资源 ${key} 还不存在，inc 之前先 set`))
            break
          }
          if (typeof op.value !== 'number' || !Number.isFinite(op.value)) {
            issues.push(issue('error', `${at}.value`, '增减量必须是数字'))
            break
          }
          draft.resources[key] = current + op.value
        }
        checkRange(key, draft.resources[key], `resources.${key}`, issues)
        applied.push(at)
        continue
      }

      // ---- relations ----
      if (root === 'relations') {
        if (parts.length !== 3) {
          issues.push(issue('error', `${at}.path`, '关系路径必须是 relations.<名字>.<字段>'))
          break
        }
        const name = second
        const field = third
        if (typeof name !== 'string' || name.length === 0 || name.length > 32) {
          issues.push(issue('error', `${at}.path`, '关系名长度需在 1~32 之间'))
          break
        }
        if (!RELATION_FIELDS.has(field)) {
          issues.push(issue('error', `${at}.path`, `关系字段只能是 ${[...RELATION_FIELDS].join('/')}`))
          break
        }
        const card = ensureRelation(draft, name)
        if (kind === 'set') {
          card[field] = op.value
        } else {
          if (typeof card[field] !== 'number') {
            issues.push(issue('error', `${at}.path`, `${field} 还不是数字，不能 inc`))
            break
          }
          if (typeof op.value !== 'number' || !Number.isFinite(op.value)) {
            issues.push(issue('error', `${at}.value`, '增减量必须是数字'))
            break
          }
          card[field] = card[field] + op.value
        }
        if (field !== 'note') checkRange(field, card[field], `relations.${name}.${field}`, issues)
        applied.push(at)
        continue
      }

      // ---- clock / scene / flags ----
      if (root === 'clock' || root === 'scene') {
        // scene.life.<字段> 单独放行：场景寿命必须能被单据推进，否则它永远停在 1/8。
        if (root === 'scene' && parts.length === 3 && second === 'life') {
          const field = third
          if (!['used', 'max', 'exit'].includes(field)) {
            issues.push(issue('error', `${at}.path`, 'scene.life 只能写 used / max / exit'))
            break
          }
          if (!isPlainObject(draft.scene.life)) draft.scene.life = { used: 0, max: 0, exit: '' }
          if (kind === 'inc') {
            const current = draft.scene.life[field]
            if (typeof current !== 'number' || !Number.isInteger(op.value) || op.value <= 0) {
              issues.push(issue('error', at, 'life 的增量必须是正整数'))
              break
            }
            draft.scene.life[field] = current + op.value
          } else {
            if (field === 'exit') {
              if (typeof op.value !== 'string') {
                issues.push(issue('error', `${at}.value`, 'exit 必须是字符串'))
                break
              }
            } else if (!Number.isInteger(op.value) || op.value < 0) {
              issues.push(issue('error', `${at}.value`, `${field} 必须是非负整数`))
              break
            }
            draft.scene.life[field] = op.value
          }
          applied.push(at)
          continue
        }
        if (parts.length !== 2) {
          issues.push(issue('error', `${at}.path`, `${root} 路径只能是 ${root}.<字段>`))
          break
        }
        if (second === 'day' && kind === 'set') {
          if (!Number.isInteger(op.value) || op.value < 1) {
            issues.push(issue('error', `${at}.value`, 'day 必须是 ≥1 的整数'))
            break
          }
          draft.clock.day = op.value
          applied.push(at)
          continue
        }
        if (second === 'day' && kind === 'inc') {
          if (!Number.isInteger(op.value) || op.value <= 0) {
            issues.push(issue('error', `${at}.value`, 'day 的增量必须是正整数'))
            break
          }
          draft.clock.day += op.value
          applied.push(at)
          continue
        }
        const value = op.value
        if (kind === 'set') {
          if (!isScalar(value)) {
            issues.push(issue('error', `${at}.value`, `${root}.${second} 只能是字符串/数字/布尔/null`))
            break
          }
          draft[root][second] = value
          applied.push(at)
          continue
        }
        // inc 只对数字字段有意义
        const current = draft[root][second]
        if (typeof current !== 'number' || !Number.isFinite(current) || typeof value !== 'number') {
          issues.push(issue('error', `${at}.path`, `${root}.${second} 不是数字，不能 inc`))
          break
        }
        draft[root][second] = current + value
        applied.push(at)
        continue
      }

      if (root === 'flags') {
        if (parts.length !== 2) {
          issues.push(issue('error', `${at}.path`, 'flag 路径只能是 flags.<名字>'))
          break
        }
        const name = second
        if (name.length > 40) {
          issues.push(issue('error', `${at}.path`, 'flag 名字最长 40 字符'))
          break
        }
        if (kind === 'inc') {
          const current = draft.flags[name]
          if (typeof current !== 'number' || typeof op.value !== 'number') {
            issues.push(issue('error', `${at}.path`, `${name} 不是数字，不能 inc`))
            break
          }
          draft.flags[name] = current + op.value
          applied.push(at)
          continue
        }
        if (!isScalar(op.value)) {
          issues.push(issue('error', `${at}.value`, 'flag 只能是字符串/数字/布尔/null'))
          break
        }
        draft.flags[name] = op.value
        applied.push(at)
        continue
      }

      issues.push(issue('error', `${at}.path`, `不支持的路径 ${op.path}`))
      break
    }

    // ---- push ----
    if (kind === 'push') {
      if (!parts || parts.length !== 1) {
        issues.push(issue('error', `${at}.path`, 'push 的路径只能是 journal/inventory/goals'))
        break
      }
      const list = parts[0]
      if (!ARRAY_KEYS.has(list)) {
        issues.push(issue('error', `${at}.path`, `${list} 不能用 push`))
        break
      }
      if (!isPlainObject(op.value)) {
        issues.push(issue('error', `${at}.value`, 'push 的值必须是对象'))
        break
      }

      if (list === 'journal') {
        const entry = op.value
        if (typeof entry.text !== 'string' || entry.text.trim() === '') {
          issues.push(issue('error', `${at}.value`, 'journal 条目必须有非空 text'))
          break
        }
        if (entry.text.length > 400) {
          issues.push(issue('warn', `${at}.value`, 'journal 条目超过 400 字，考虑压缩'))
        }
        const lastSeq = draft.journal.reduce((max, e) => (Number.isInteger(e?.seq) ? Math.max(max, e.seq) : max), 0)
        draft.journal.push({
          seq: lastSeq + 1,
          day: Number.isInteger(entry.day) ? entry.day : draft.clock.day,
          text: entry.text,
        })
        if (draft.journal.length > MAX_JOURNAL) {
          issues.push(issue('warn', 'journal', `日志超过 ${MAX_JOURNAL} 条，建议另存归档`))
        }
        applied.push(at)
        continue
      }

      if (list === 'inventory') {
        const item = op.value
        if (typeof item.name !== 'string' || item.name.trim() === '') {
          issues.push(issue('error', `${at}.value`, '物品必须有非空 name'))
          break
        }
        const qty = item.qty === undefined ? 1 : item.qty
        if (!Number.isInteger(qty) || qty < 1) {
          issues.push(issue('error', `${at}.value`, '物品数量必须是正整数'))
          break
        }
        const existing = draft.inventory.find((e) => e && e.name === item.name)
        if (existing) {
          existing.qty += qty
        } else {
          draft.inventory.push({ name: item.name, qty })
        }
        if (draft.inventory.length > MAX_ITEMS) {
          issues.push(issue('warn', 'inventory', `物品超过 ${MAX_ITEMS} 条`))
        }
        applied.push(at)
        continue
      }

      // goals
      const goal = op.value
      if (typeof goal.text !== 'string' || goal.text.trim() === '') {
        issues.push(issue('error', `${at}.value`, '目标必须有非空 text'))
        break
      }
      const progress = goal.progress === undefined ? 0 : goal.progress
      if (typeof progress !== 'number' || progress < 0 || progress > 100) {
        issues.push(issue('error', `${at}.value`, '目标进度必须在 0~100 之间'))
        break
      }
      const status = goal.status === undefined ? 'active' : goal.status
      if (!['active', 'done', 'failed'].includes(status)) {
        issues.push(issue('error', `${at}.value`, '目标状态只能是 active/done/failed'))
        break
      }
      draft.goals.push({
        id: typeof goal.id === 'string' && goal.id ? goal.id : `g${draft.goals.length + 1}`,
        text: goal.text,
        progress,
        status,
      })
      if (draft.goals.length > MAX_GOALS) {
        issues.push(issue('warn', 'goals', `目标超过 ${MAX_GOALS} 条`))
      }
      applied.push(at)
      continue
    }

    // ---- consume：从物品栏交付 / 消耗 ----
    if (kind === 'consume') {
      if (!parts || parts.length !== 1 || parts[0] !== 'inventory') {
        issues.push(issue('error', `${at}.path`, 'consume 的路径只能是 inventory'))
        break
      }
      if (!isPlainObject(op.value)) {
        issues.push(issue('error', `${at}.value`, 'consume 的值必须是 { name, qty }'))
        break
      }
      const name = typeof op.value.name === 'string' ? op.value.name.trim() : ''
      if (name === '') {
        issues.push(issue('error', `${at}.value`, 'consume 需要物品 name'))
        break
      }
      const qty = op.value.qty === undefined ? 1 : op.value.qty
      if (!Number.isInteger(qty) || qty < 1) {
        issues.push(issue('error', `${at}.value`, 'consume 的 qty 必须是正整数'))
        break
      }
      const idx = draft.inventory.findIndex((e) => e && e.name === name)
      if (idx < 0) {
        issues.push(issue('error', `${at}.value`, `物品栏里没有「${name}」`))
        break
      }
      const have = Number.isInteger(draft.inventory[idx].qty) ? draft.inventory[idx].qty : 1
      if (have < qty) {
        issues.push(issue('error', `${at}.value`, `「${name}」只有 ${have} 件，不能取用 ${qty} 件`))
        break
      }
      if (have === qty) draft.inventory.splice(idx, 1)
      else draft.inventory[idx].qty = have - qty
      applied.push(at)
      continue
    }

    issues.push(issue('error', `${at}.op`, `未知操作 ${JSON.stringify(kind)}，只支持 set/inc/push/consume`))
    break
  }

  if (issues.some((i) => i.level === 'error')) {
    return { ok: false, state, applied, issues, note }
  }

  // 整批通过后再做一次全量校验，挡住「每一步都对、拼起来不对」的情况。
  const stateIssues = validateState(draft, state)
  const hard = stateIssues.filter((i) => i.level === 'error')
  if (hard.length > 0) {
    return { ok: false, state, applied, issues: [...issues, ...hard], note }
  }

  draft.rev = Number.isInteger(state.rev) ? state.rev + 1 : 1
  draft.updatedAt = typeof options.now === 'string' ? options.now : new Date().toISOString()
  if (note) draft.lastNote = note

  return { ok: true, state: draft, applied, issues: [...issues, ...stateIssues], note }
}

/**
 * 全量校验。previous 存在时会额外检查「时间不能倒流」这类跨版本规则。
 */
export function validateState(state, previous) {
  const issues = []

  if (!isPlainObject(state)) {
    return [issue('error', 'state', '状态必须是对象')]
  }
  if (state.schema !== STATE_SCHEMA) {
    issues.push(issue('error', 'schema', `schema 必须是 ${STATE_SCHEMA}`))
  }
  if (!Number.isInteger(state.rev) || state.rev < 0) {
    issues.push(issue('error', 'rev', 'rev 必须是非负整数'))
  }

  for (const key of Object.keys(state)) {
    if (!TOP_KEYS.includes(key) && !['schema', 'engine', 'rev', 'updatedAt', 'lastNote'].includes(key)) {
      issues.push(issue('warn', key, `未知顶层键 ${key}，会被保留但不参与叙事`))
    }
  }

  // clock
  if (!isPlainObject(state.clock)) {
    issues.push(issue('error', 'clock', 'clock 必须是对象'))
  } else {
    if (!Number.isInteger(state.clock.day) || state.clock.day < 1) {
      issues.push(issue('error', 'clock.day', 'day 必须是 ≥1 的整数'))
    }
    for (const f of ['date', 'phase', 'weather']) {
      if (state.clock[f] !== undefined && typeof state.clock[f] !== 'string') {
        issues.push(issue('error', `clock.${f}`, `${f} 必须是字符串`))
      }
    }
    if (previous && isPlainObject(previous.clock) && Number.isInteger(previous.clock.day)) {
      if (Number.isInteger(state.clock.day) && state.clock.day < previous.clock.day) {
        issues.push(issue('error', 'clock.day', `时间倒流：上一版第 ${previous.clock.day} 日，现在是第 ${state.clock.day} 日`))
      }
    }
  }

  // scene（含寿命）
  if (!isPlainObject(state.scene)) {
    issues.push(issue('error', 'scene', 'scene 必须是对象'))
  } else {
    const life = state.scene.life
    if (life !== undefined) {
      if (!isPlainObject(life)) {
        issues.push(issue('error', 'scene.life', 'life 必须是对象'))
      } else {
        for (const key of ['used', 'max']) {
          const v = life[key]
          if (v !== undefined && (!Number.isInteger(v) || v < 0)) {
            issues.push(issue('error', `scene.life.${key}`, `${key} 必须是非负整数`))
          }
        }
        if (typeof life.exit !== 'string' && life.exit !== undefined) {
          issues.push(issue('error', 'scene.life.exit', 'exit 必须是字符串'))
        }
        if (Number.isInteger(life.max) && life.max > 0 && Number.isInteger(life.used) && life.used > life.max) {
          issues.push(issue('warn', 'scene.life.used', `已用 ${life.used} 轮，超过寿命 ${life.max}，该收尾了`))
        }
      }
    }
  }

  // resources
  if (!isPlainObject(state.resources)) {
    issues.push(issue('error', 'resources', 'resources 必须是对象'))
  } else {
    for (const [key, value] of Object.entries(state.resources)) {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        issues.push(issue('error', `resources.${key}`, '资源值必须是数字'))
        continue
      }
      checkRange(key, value, `resources.${key}`, issues)
    }
  }

  // relations
  if (!isPlainObject(state.relations)) {
    issues.push(issue('error', 'relations', 'relations 必须是对象'))
  } else {
    const names = Object.keys(state.relations)
    if (names.length > MAX_RELATIONS) {
      issues.push(issue('warn', 'relations', `关系超过 ${MAX_RELATIONS} 个`))
    }
    for (const name of names) {
      const card = state.relations[name]
      if (!isPlainObject(card)) {
        issues.push(issue('error', `relations.${name}`, '关系卡必须是对象'))
        continue
      }
      for (const [field, value] of Object.entries(card)) {
        if (!RELATION_FIELDS.has(field)) {
          issues.push(issue('warn', `relations.${name}.${field}`, `未知关系字段 ${field}`))
          continue
        }
        if (field === 'note') {
          if (typeof value !== 'string') issues.push(issue('error', `relations.${name}.note`, 'note 必须是字符串'))
          continue
        }
        checkRange(field, value, `relations.${name}.${field}`, issues)
      }
    }
  }

  // flags
  if (!isPlainObject(state.flags)) {
    issues.push(issue('error', 'flags', 'flags 必须是对象'))
  }

  // inventory
  if (!Array.isArray(state.inventory)) {
    issues.push(issue('error', 'inventory', 'inventory 必须是数组'))
  } else {
    for (const [i, item] of state.inventory.entries()) {
      if (!isPlainObject(item) || typeof item.name !== 'string' || item.name === '') {
        issues.push(issue('error', `inventory[${i}]`, '物品必须有 name'))
      }
    }
  }

  // goals
  if (!Array.isArray(state.goals)) {
    issues.push(issue('error', 'goals', 'goals 必须是数组'))
  } else {
    for (const [i, goal] of state.goals.entries()) {
      if (!isPlainObject(goal) || typeof goal.text !== 'string' || goal.text === '') {
        issues.push(issue('error', `goals[${i}]`, '目标必须有 text'))
        continue
      }
      if (
        goal.progress !== undefined &&
        (typeof goal.progress !== 'number' || !Number.isFinite(goal.progress) || goal.progress < 0 || goal.progress > 100)
      ) {
        issues.push(issue('error', `goals[${i}].progress`, 'progress 必须是 0~100 的数字'))
      }
      if (goal.status !== undefined && !['active', 'done', 'failed'].includes(goal.status)) {
        issues.push(issue('error', `goals[${i}].status`, 'status 只能是 active / done / failed'))
      }
    }
  }

  // journal
  if (!Array.isArray(state.journal)) {
    issues.push(issue('error', 'journal', 'journal 必须是数组'))
  } else {
    if (state.journal.length > MAX_JOURNAL) {
      issues.push(issue('warn', 'journal', `日志超过 ${MAX_JOURNAL} 条`))
    }
    for (const [i, entry] of state.journal.entries()) {
      if (!isPlainObject(entry) || typeof entry.text !== 'string' || entry.text === '') {
        issues.push(issue('error', `journal[${i}]`, '日志条目必须有 text'))
        continue
      }
      if (!Number.isInteger(entry.seq)) {
        issues.push(issue('error', `journal[${i}].seq`, '日志条目必须有整数 seq'))
        continue
      }
      if (i > 0) {
        const prev = state.journal[i - 1]
        if (Number.isInteger(prev?.seq) && entry.seq <= prev.seq) {
          issues.push(issue('error', `journal[${i}].seq`, `seq 必须递增（前一条 ${prev.seq}，这一条 ${entry.seq}）`))
        }
      }
    }
  }

  return issues
}

/** 给模型看的一行摘要。刻意压到 400 字以内，避免每轮白付 token。 */
export function summarize(state) {
  if (!isPlainObject(state)) return '（状态不可读）'
  const clock = state.clock ?? {}
  const scene = state.scene ?? {}
  const res = state.resources ?? {}
  const parts = []

  const day = Number.isInteger(clock.day) ? `第${clock.day}日` : ''
  const phase = [clock.date, clock.phase, clock.weather].filter((s) => typeof s === 'string' && s).join(' ')
  parts.push([day, phase].filter(Boolean).join(' ') || '时间未定')

  if (scene.location) parts.push(String(scene.location))
  if (scene.summary) parts.push(String(scene.summary).slice(0, 40))
  if (scene.life && Number.isInteger(scene.life.max) && scene.life.max > 0) {
    parts.push(`场景 ${Number.isInteger(scene.life.used) ? scene.life.used : 0}/${scene.life.max} 轮`)
  }

  const resourceNames = { hp: '生命值', sp: '精神值', points: '点数', money: '金钱' }
  const resText = Object.entries(res)
    .filter(([, v]) => typeof v === 'number')
    .map(([k, v]) => `${resourceNames[k] ?? k} ${v}`)
    .join(' / ')
  if (resText) parts.push(resText)

  const relText = Object.entries(state.relations ?? {})
    .slice(0, 6)
    .map(([name, card]) => {
      const level = card?.level ?? 0
      const aff = card?.affinity
      const sus = card?.suspicion
      const extra = [typeof aff === 'number' ? `好感${aff}` : '', typeof sus === 'number' ? `怀疑${sus}` : '']
        .filter(Boolean)
        .join('/')
      return `${name} 等级${level}${extra ? `(${extra})` : ''}`
    })
    .join('，')
  if (relText) parts.push(`关系：${relText}`)

  const activeGoals = (state.goals ?? []).filter((g) => g?.status === 'active')
  if (activeGoals.length) {
    parts.push(`目标：${activeGoals.map((g) => `${g.text}(${g.progress ?? 0}%)`).slice(0, 3).join('；')}`)
  }

  const flags = Object.entries(state.flags ?? {})
  if (flags.length) {
    parts.push(`标记：${flags.map(([k, v]) => `${k}=${String(v)}`).slice(0, 6).join(' ')}`)
  }

  const last = state.journal?.[state.journal.length - 1]
  if (last?.text) parts.push(`最近：${String(last.text).slice(0, 60)}`)

  return `【叙事状态】${parts.join(' ｜ ')}`
}

/** 校验结果聚合：给面板和工具返回一个统一口径。 */
export function tally(issues) {
  const list = Array.isArray(issues) ? issues : []
  const errors = list.filter((i) => i.level === 'error')
  const warns = list.filter((i) => i.level === 'warn')
  return { ok: errors.length === 0, errors: errors.length, warns: warns.length }
}
