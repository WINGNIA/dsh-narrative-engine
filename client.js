/**
 * 叙事引擎 · Web 面板（0.2）
 *
 * 0.1 的面板是写死的几个格子。0.2 改成「按注册表渲染」：
 *   面板正文由 Host 用 panel.json 的字段表排好，这里只负责显示。
 * 另外多三块：场景寿命、自检结果、本轮命中词条 —— 这三样是 0.2 新增的能力，
 * 不摆出来玩家就不知道引擎到底拦住了什么。
 */

window.__ModuleLoader__.load({
  id: '@local/dsh-narrative-engine',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useMemo } = React

    const POLL_MS = 6000

    const CSS = `
.nre-root {
  margin: 6px 0 2px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1);
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  overflow: hidden;
}
.nre-head {
  display: flex; align-items: center; gap: 8px; width: 100%;
  padding: 6px 10px; border: 0; background: transparent; color: inherit;
  font: inherit; text-align: left; cursor: pointer;
}
.nre-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--dsw-alias-state-idle-primary); }
.nre-dot.ok { background: var(--dsw-alias-state-success-primary); }
.nre-dot.warn { background: var(--dsw-alias-state-warn-primary); }
.nre-dot.error { background: var(--dsw-alias-state-error-primary); }
.nre-title { font-weight: 600; color: var(--dsw-alias-label-primary); flex: none; }
.nre-badge {
  flex: none; padding: 0 5px; border-radius: 4px; font-size: 10px; line-height: 15px;
  background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary);
}
.nre-summary { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nre-rev { flex: none; font-variant-numeric: tabular-nums; opacity: .8; }
.nre-caret { flex: none; opacity: .7; }
.nre-body { border-top: 1px solid var(--dsw-alias-border-l1); padding: 10px 12px 12px; max-height: 46vh; overflow: auto; }
.nre-sec { margin-bottom: 12px; }
.nre-sec:last-child { margin-bottom: 0; }
.nre-sec-h {
  display: flex; align-items: center; gap: 6px;
  font-size: 11px; opacity: .72; margin-bottom: 5px;
  text-transform: uppercase; letter-spacing: .04em;
}
.nre-pre {
  margin: 0; padding: 8px 10px; border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px; line-height: 1.55; white-space: pre-wrap; word-break: break-word;
}
.nre-life { display: flex; align-items: center; gap: 8px; }
.nre-life-bar {
  position: relative; flex: 1 1 auto; height: 5px; border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2); overflow: hidden;
}
.nre-life-bar > i { position: absolute; inset: 0 auto 0 0; border-radius: 999px; background: var(--dsw-alias-brand-primary); }
.nre-life-bar.full > i { background: var(--dsw-alias-state-warn-primary); }
.nre-life-text { flex: none; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-primary); }
.nre-exit { margin-top: 4px; opacity: .72; }
.nre-row { display: flex; gap: 8px; padding: 2px 0; }
.nre-row b { color: var(--dsw-alias-label-primary); font-weight: 600; }
.nre-tail { margin-left: auto; flex: none; opacity: .72; font-variant-numeric: tabular-nums; }
.nre-issue { margin-top: 6px; padding: 6px 8px; border-radius: 7px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-state-error-primary); white-space: pre-wrap; }
.nre-foot { display: flex; align-items: center; gap: 8px; margin-top: 12px; }
.nre-btn {
  padding: 3px 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 7px;
  background: transparent; color: var(--dsw-alias-label-primary); font: inherit; cursor: pointer;
}
.nre-btn:hover { background: var(--dsw-alias-bg-layer-2); }
.nre-btn:disabled { opacity: .5; cursor: default; }
.nre-path { margin-left: auto; opacity: .5; font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; direction: rtl; }
.nre-ok { color: var(--dsw-alias-state-success-primary); }
.nre-bad { color: var(--dsw-alias-state-error-primary); }
.nre-warn { color: var(--dsw-alias-state-warn-primary); }
`

    function Section(props) {
      return h(
        'div',
        { className: 'nre-sec' },
        h('div', { className: 'nre-sec-h' }, props.title),
        props.children,
      )
    }

    function mark(flag) {
      return h('span', { className: flag ? 'nre-ok' : 'nre-bad' }, flag ? '✓' : '✗')
    }

    function NarrativePanel(props) {
      const [data, setData] = useState(null)
      const [open, setOpen] = useState(true)
      const [busy, setBusy] = useState(false)
      const [full, setFull] = useState(false)
      const [error, setError] = useState('')

      const sessionId = props && props.sessionId ? String(props.sessionId) : ''

      const load = useCallback(async () => {
        try {
          const query = sessionId ? `?session=${encodeURIComponent(sessionId)}` : ''
          const res = await fetch(`/narrative/state${query}`, {
            headers: { accept: 'application/json' },
            credentials: 'same-origin',
            cache: 'no-store',
          })
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          const json = await res.json()
          setData(json)
          setError('')
        } catch (e) {
          setError(String((e && e.message) || e))
        }
      }, [sessionId])

      useEffect(() => {
        let alive = true
        const tick = () => {
          if (alive) load()
        }
        tick()
        const timer = setInterval(tick, POLL_MS)
        return () => {
          alive = false
          clearInterval(timer)
        }
      }, [load])

      const refresh = useCallback(async () => {
        setBusy(true)
        await load()
        setBusy(false)
      }, [load])

      if (error && !data) {
        return h(
          'div',
          { className: 'nre-root' },
          h(
            'div',
            { className: 'nre-head', style: { cursor: 'default' } },
            h('span', { className: 'nre-dot error' }),
            h('span', { className: 'nre-title' }, '叙事引擎'),
            h('span', { className: 'nre-summary' }, `未就绪：${error}`),
          ),
        )
      }

      // 只在「叙事模式」里露面；别的模式下这一节整块不显示。
      if (!data) return null
      if (data.narrativeMode === false) return null

      const tally = (data && data.tally) || { ok: true, errors: 0, warns: 0 }
      const checks = (data && data.checks) || null
      const match = (data && data.match) || null
      const scene = (data && data.scene) || null
      const world = (data && data.world) || {}
      const rev = data && typeof data.rev === 'number' ? data.rev : 0
      const configured = !(world && world.configured === false)
      const versionCheck = (data && data.versionCheck) || null

      const versionBlock = versionCheck
        ? h(
            Section,
            { title: '版本检查' },
            h(
              'div',
              { className: `nre-row ${versionCheck.ok ? 'nre-ok' : 'nre-bad'}` },
              h('b', null, versionCheck.ok ? '✓ 版本一致' : '✗ 版本不一致'),
              h('span', null, `包 ${versionCheck.packageVersion || '—'} · 运行时 ${versionCheck.runtimeVersion || '—'} · 内核 ${versionCheck.coreVersion || '—'}`),
            ),
            versionCheck.hostRequirement
              ? h('div', { className: 'nre-exit' }, `DSH 兼容范围：${versionCheck.hostRequirement}`)
              : null,
            Array.isArray(versionCheck.issues) && versionCheck.issues.length > 0
              ? h('div', { className: 'nre-issue' }, versionCheck.issues.join('\n'))
              : null,
          )
        : null

      const dotClass = !configured
        ? 'warn'
        : versionCheck && versionCheck.ok === false
          ? 'warn'
          : !tally.ok
            ? 'error'
            : checks && checks.failed
            ? 'warn'
            : tally.warns > 0
              ? 'warn'
              : 'ok'
      const summary = configured
        ? (data && data.summary) || '正在读取状态…'
        : '待开局：世界 / 你是谁 / 身边那个人 / 基调'

      const head = h(
        'button',
        {
          type: 'button',
          className: 'nre-head',
          'aria-expanded': open,
          onClick: () => setOpen((v) => !v),
          title: open ? '收起叙事状态' : '展开叙事状态',
        },
        h('span', { className: `nre-dot ${dotClass}` }),
        h('span', { className: 'nre-title' }, configured ? world.title || '叙事' : '待开局'),
        h('span', { className: 'nre-badge' }, configured ? `版本 ${(data && data.engine) || '—'}` : '未配置'),
        h('span', { className: 'nre-summary' }, configured ? summary.replace(/^【叙事状态】/, '') : summary),
        h('span', { className: 'nre-rev' }, configured ? `修订 ${rev}` : ''),
        h('span', { className: 'nre-caret' }, open ? '▾' : '▸'),
      )

      let body = null
      if (open && !configured) {
        body = h(
          'div',
          { className: 'nre-body' },
          h(
            Section,
            { title: '开局问答' },
            h(
              'pre',
              { className: 'nre-pre' },
              [
                '这一局还没配置过，引擎不会念任何设定。',
                '',
                '回答这四个问题就能开始：',
                '1. 世界：现代都市 / 末日 / 民国谍战 / 武侠 / 太空 / 你自己描述',
                '2. 你是谁：名字、身份、有没有特殊能力',
                '3. 身边那个人：是谁，和你什么关系（可以不止一个）',
                '4. 基调：冷峻 / 温柔 / 悬疑 / 爽文 / 自己定',
                '',
                '答完引擎会用 narrative(action="setup") 写进世界包，然后开第一轮。',
              ].join('\n'),
            ),
          ),
          h(
            'div',
            { className: 'nre-foot' },
            h('button', { type: 'button', className: 'nre-btn', onClick: refresh, disabled: busy }, busy ? '刷新中…' : '刷新'),
            h('span', { className: 'nre-path', title: (data && data.stateDir) || '' }, (data && data.stateDir) || ''),
          ),
          versionBlock,
        )
      } else if (open) {
        const panelText = data && data.panel ? (full ? data.panel.full : data.panel.brief) : ''
        const life = (data && data.state && data.state.scene && data.state.scene.life) || null
        const lifeMax = life && Number.isInteger(life.max) && life.max > 0 ? life.max : 0
        const lifeUsed = life && Number.isInteger(life.used) ? life.used : 0
        const lifePct = lifeMax > 0 ? Math.max(0, Math.min(100, (lifeUsed / lifeMax) * 100)) : 0
        const expired = lifeMax > 0 && lifeUsed >= lifeMax

        const sceneBlock = scene && (scene.name || scene.id)
          ? h(
              Section,
              { title: '场景零件' },
              h(
                'div',
                { className: 'nre-life' },
                h('span', { className: 'nre-life-text' }, scene.name || scene.id),
                h(
                  'span',
                  { className: `nre-life-bar${expired ? ' full' : ''}` },
                  h('i', { style: { width: `${lifePct}%` } }),
                ),
                h('span', { className: 'nre-life-text' }, scene.status || ''),
              ),
              Array.isArray(scene.exit) && scene.exit.length > 0
                ? h('div', { className: 'nre-exit' }, `退出条件：${scene.exit.join(' / ')}`)
                : null,
            )
          : null

        const checkBlock = checks
          ? h(
              Section,
              { title: '上一轮自检' },
              h(
                'div',
                null,
                h('span', null, '格式 '),
                mark(checks.format && checks.format.hasPanel && checks.format.hasOptions && checks.format.order),
                h('span', null, ' · 数字 '),
                mark(checks.numbers && checks.numbers.ok),
                h('span', null, ' · 寿命 '),
                mark(checks.lifespan && checks.lifespan.ok),
              ),
              checks.advice
                ? h('div', { className: 'nre-issue', style: { color: 'var(--dsw-alias-state-warn-primary)' } }, checks.advice)
                : null,
              Array.isArray(checks.issues) && checks.issues.length > 0
                ? h('div', { className: 'nre-issue' }, checks.issues.join('\n'))
                : null,
            )
          : null

        const matchBlock = match && Array.isArray(match.picked) && match.picked.length > 0
          ? h(
              Section,
              { title: `本轮词条 ${match.picked.length} 条 · ${match.used || 0}/${match.budget || 0} 字` },
              match.picked.map((c) =>
                h(
                  'div',
                  { className: 'nre-row', key: c.id },
                  h('b', null, c.name),
                  h('span', null, c.reason || ''),
                ),
              ),
              Array.isArray(match.dropped) && match.dropped.length > 0
                ? h('div', { className: 'nre-exit' }, `因预算被裁：${match.dropped.map((d) => d.name).join('、')}`)
                : null,
              typeof match.truncated === 'boolean'
                ? h(
                    'div',
                    { className: 'nre-exit' },
                    match.truncated
                      ? `开机卡主干被剪到 ${match.baseLines ?? '?'} 行；词条 ${match.cardLines ?? match.picked.length} 条仍在`
                      : `开机卡 ${match.lines ?? '?'} 行（主干 ${match.baseLines ?? '?'} + 词条 ${match.cardLines ?? match.picked.length}）`,
                  )
                : null,
            )
          : null

        body = h(
          'div',
          { className: 'nre-body' },
          h(
            Section,
            { title: full ? '状态面板 · 全量' : '状态面板 · 简版' },
            panelText
              ? h('pre', { className: 'nre-pre' }, panelText)
              : h('div', { className: 'nre-exit' }, '（引擎还没收到账本）'),
          ),
          sceneBlock,
          checkBlock,
          matchBlock,
          versionBlock,
          !tally.ok
            ? h(
                'div',
                { className: 'nre-issue' },
                ((data && data.issues) || [])
                  .filter((i) => i && i.level === 'error')
                  .map((i) => `${i.path}: ${i.message}`)
                  .join('\n'),
              )
            : null,
          h(
            'div',
            { className: 'nre-foot' },
            h('button', { type: 'button', className: 'nre-btn', onClick: () => setFull((v) => !v) }, full ? '看简版' : '看全版'),
            h('button', { type: 'button', className: 'nre-btn', onClick: refresh, disabled: busy }, busy ? '刷新中…' : '刷新'),
            h('span', { className: 'nre-path', title: (data && data.stateDir) || '' }, (data && data.stateDir) || ''),
          ),
        )
      }

      return h('div', { className: 'nre-root' }, h('style', null, CSS), head, body)
    }

    /** 插件管理页「叙事引擎」详情下的版本检查小节（只对 @local/dsh-narrative-engine 渲染）。 */
    function VersionDetailSection(props) {
      const [state, setState] = useState(null)
      const [error, setError] = useState('')
      const [busy, setBusy] = useState(false)
      const load = useCallback(async () => {
        setBusy(true)
        try {
          const res = await fetch('/narrative/version', {
            headers: { accept: 'application/json' },
            credentials: 'same-origin',
            cache: 'no-store',
          })
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          setState(await res.json())
          setError('')
        } catch (e) {
          setError(String((e && e.message) || e))
        } finally {
          setBusy(false)
        }
      }, [])
      useEffect(() => {
        load()
      }, [load])
      const subject = props && props.subject
      const pkg = subject && subject.pkg
      if (!(subject && subject.kind === 'bundle' && pkg && pkg.name === '@local/dsh-narrative-engine')) return null
      const wrap = {
        marginTop: 12, padding: '10px 12px', border: '1px solid var(--dsw-alias-border-l1, #ddd)',
        borderRadius: 10, fontSize: 12, lineHeight: 1.6,
      }
      const errorColor = 'var(--dsw-alias-state-error-primary, #c33)'
      return h(
        'div',
        { style: wrap, 'data-narrative-version-check': '' },
        h('div', { style: { fontWeight: 600, marginBottom: 4 } }, '版本检查'),
        error ? h('div', { style: { color: errorColor } }, `检查失败：${error}`) : null,
        state
          ? h(
              'div',
              null,
              h(
                'div',
                { style: { color: state.ok ? 'var(--dsw-alias-state-success-primary, #2c8a4b)' : 'var(--dsw-alias-state-warn-primary, #b67600)' } },
                state.ok ? '✓ 版本一致' : '✗ 版本不一致',
              ),
              h('div', null, `插件包 ${state.packageVersion || '—'} · 运行时 ${state.runtimeVersion || '—'} · 内核 ${state.coreVersion || '—'}`),
              state.hostRequirement ? h('div', null, `DSH 兼容范围：${state.hostRequirement}`) : null,
              Array.isArray(state.issues) && state.issues.length > 0
                ? h('div', { style: { color: errorColor } }, state.issues.join('；'))
                : null,
            )
          : (!error ? h('div', null, '正在检查…') : null),
        h(
          'button',
          {
            type: 'button', onClick: load, disabled: busy,
            style: {
              marginTop: 6, padding: '3px 10px', border: '1px solid var(--dsw-alias-border-l2, #ccc)',
              borderRadius: 7, background: 'transparent', color: 'inherit', cursor: 'pointer', font: 'inherit',
            },
          },
          busy ? '检查中…' : '再检查一次',
        ),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.session.panel.section', () =>
          ctx.slots.register(
            {
              name: 'conversation.session.panel.section',
              id: 'narrative-engine',
              order: 5,
              label: '叙事引擎',
            },
            NarrativePanel,
          ),
        )
        ctx.slots.inject('plugins.detail.section', () =>
          ctx.slots.register(
            {
              name: 'plugins.detail.section',
              id: 'narrative-engine-version-check',
              order: 40,
            },
            VersionDetailSection,
          ),
        )
      },
    }
  },
})
