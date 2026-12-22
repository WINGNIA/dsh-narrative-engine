import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { ENGINE_VERSION as runtimeVersion } from '../index.js'
import { ENGINE_VERSION as coreVersion } from '../engine.js'
import { getVersionState, versionStateText } from '../version.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const packageDir = path.resolve(here, '..')
const pkg = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8'))

test('版本检查：package.json / 运行时 / 内核 / 两个 locale 标题是同一个版本，且声明了 engines.dsh', () => {
  const v = getVersionState({ packageDir, runtimeVersion, coreVersion })
  assert.equal(v.ok, true, JSON.stringify(v.issues))
  assert.equal(v.packageVersion, pkg.version)
  assert.equal(v.runtimeVersion, pkg.version)
  assert.equal(v.coreVersion, pkg.version)
  assert.equal(v.hostRequirement, pkg.engines.dsh)
  assert.match(v.localeTitles.zh, new RegExp(pkg.version.replaceAll('.', '\\.')))
  assert.match(v.localeTitles.en, new RegExp(pkg.version.replaceAll('.', '\\.')))
  assert.match(versionStateText(v), /版本检查通过/)
})

test('版本检查：运行时落后（改了代码还没重载）时明确报不一致', () => {
  const v = getVersionState({ packageDir, runtimeVersion: '0.0.0-old', coreVersion: '0.0.0-old' })
  assert.equal(v.ok, false)
  assert.ok(v.issues.some((i) => /运行时 0\.0\.0-old/.test(i)))
  assert.ok(v.issues.some((i) => /重载/.test(i)))
  assert.ok(v.issues.some((i) => /内核版本 0\.0\.0-old/.test(i)))
  assert.match(versionStateText(v), /版本检查未通过/)
})

test('版本检查：加一个不存在的包目录也不会抛异常', () => {
  const v = getVersionState({ packageDir: path.join(packageDir, '__missing__'), runtimeVersion: '0.0.1', coreVersion: '0.0.1' })
  assert.equal(v.ok, false)
  assert.ok(v.issues.length > 0)
})
