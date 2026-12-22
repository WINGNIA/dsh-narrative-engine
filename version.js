/**
 * 叙事引擎版本检查（纯文件读取，不依赖 DSH 运行时）。
 *
 * 检查四件事是否说同一个版本：
 *   1. package.json 的 version（插件列表 / 插件管理读到的那个）
 *   2. index.js 里已加载的 ENGINE_VERSION（运行时 / 面板头部 badge）
 *   3. engine.js 的 ENGINE_VERSION（核心）
 *   4. locale/zh.json、locale/en.json 的 meta.title（插件列表卡片上显示的那个）
 * 并确认 package.json 已声明 engines.dsh —— 宿主才会做 DSH 兼容性检查。
 */

import fs from 'node:fs'
import path from 'node:path'

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

export function getVersionState({ packageDir, runtimeVersion, coreVersion }) {
  const pkg = readJson(path.join(packageDir, 'package.json'))
  const packageVersion = typeof pkg?.version === 'string' ? pkg.version : ''
  const issues = []

  if (!packageVersion) issues.push('读不到 package.json 的 version')
  if (runtimeVersion !== packageVersion) {
    issues.push(`运行时 ${runtimeVersion || '?'} 与 package.json ${packageVersion || '?'} 不一致——改过代码后需要重载插件`)
  }
  if (coreVersion !== packageVersion) {
    issues.push(`engine.js 内核版本 ${coreVersion || '?'} 与 package.json ${packageVersion || '?'} 不一致`)
  }

  const localeTitles = {}
  for (const lang of ['zh', 'en']) {
    const loc = readJson(path.join(packageDir, 'locale', `${lang}.json`))
    const title = typeof loc?.meta?.title === 'string' ? loc.meta.title : ''
    localeTitles[lang] = title
    if (!title) issues.push(`locale/${lang}.json 缺少 meta.title`)
    else if (packageVersion && !title.includes(packageVersion)) {
      issues.push(`locale/${lang}.json 的标题没带版本号 ${packageVersion}：「${title}」`)
    }
  }

  const hostRequirement = typeof pkg?.engines?.dsh === 'string' ? pkg.engines.dsh : null
  if (!hostRequirement) issues.push('package.json 未声明 engines.dsh：DSH 宿主不会检查兼容性')

  return {
    ok: issues.length === 0,
    packageVersion,
    runtimeVersion: runtimeVersion || '',
    coreVersion: coreVersion || '',
    hostRequirement,
    localeTitles,
    issues,
  }
}

export function versionStateText(v) {
  const lines = [
    `叙事引擎 ${v.packageVersion || '?'}（运行时 ${v.runtimeVersion || '?'} · 内核 ${v.coreVersion || '?'}）`,
    v.ok ? '版本检查通过：package.json、运行时、内核与界面标签一致；DSH 兼容范围已声明。' : '版本检查未通过：',
  ]
  for (const issue of v.issues || []) lines.push(`- ${issue}`)
  if (v.hostRequirement) lines.push(`DSH 兼容范围：${v.hostRequirement}（由 DSH 插件管理器校验）`)
  return lines.join('\n')
}
