// 版本一致性检查 CLI：npm run check:version（失败时退出码 1）
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { ENGINE_VERSION as runtimeVersion } from '../index.js'
import { ENGINE_VERSION as coreVersion } from '../engine.js'
import { getVersionState, versionStateText } from '../version.js'

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const state = getVersionState({ packageDir, runtimeVersion, coreVersion })
process.stdout.write(`${versionStateText(state)}\n`)
if (!state.ok) process.exitCode = 1
