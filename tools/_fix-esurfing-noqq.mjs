#!/usr/bin/env node
/**
 * 关掉「天翼校园自动启动」里**自动拉起 QQ** 那一段（需要管理员权限跑）。
 *
 * 起因（2026-11-30 00:06 实锤）：
 *   计划任务 `ESurfing-AutoStart`（登录后 30s / 解锁后 15s / 每 10 分钟巡检兜底）
 *   → wscript RunHidden.vbs → powershell Start-ESurfingClient.ps1
 *   → Ensure-QQRunning() → Start-Process QQ.exe /background
 *   原本是好意（校园网认证通了再拉 QQ，让它一开就有网），但 QQ 被腾讯踢下线时
 *   它起来只能停在登录页 ⇒ 关掉登录窗 → 进程退出 → 10 分钟后又被拉起来 → 一直弹。
 *
 * 改法（最小、可逆）：在 `function Ensure-QQRunning {` 里第一行插一个 `return`，
 *   **原始逻辑一行没删**，以后想恢复把那一行 `return` 去掉即可。
 *
 * 用法（必须管理员）：node tools\_fix-esurfing-noqq.mjs
 * 日志：logs\esurfing-noqq.log
 */
import { readFileSync, writeFileSync, copyFileSync, existsSync, appendFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const 根 = dirname(dirname(fileURLToPath(import.meta.url)))
const 日志 = join(根, 'logs', 'esurfing-noqq.log')
const 脚本 = 'C:/ProgramData/ESurfingAutoStart/Start-ESurfingClient.ps1'
const 备份 = 脚本 + '.bak-20261130'

const say = (s) => {
  console.log(s)
  try {
    appendFileSync(日志, `[${new Date().toLocaleString('zh-CN')}] ${s}\n`, 'utf8')
  } catch {}
}

say('=== 关掉「自动拉起 QQ」开始 ===')

if (!existsSync(脚本)) {
  say('❌ 找不到脚本：' + 脚本)
  process.exit(1)
}

// 权限自检（能写才是管理员）
try {
  const st = statSync(脚本)
  say(`目标脚本存在，${st.size} 字节，mtime=${st.mtime.toLocaleString('zh-CN')}`)
} catch (e) {
  say('❌ 读不到脚本：' + e.message)
  process.exit(1)
}

const 二进制 = readFileSync(脚本)
const 有BOM = 二进制[0] === 0xef && 二进制[1] === 0xbb && 二进制[2] === 0xbf
let 文本 = 二进制.toString('utf8')
if (有BOM) 文本 = 文本.slice(1)
const CRLF = 文本.includes('\r\n')
let 工作 = CRLF ? 文本.replace(/\r\n/g, '\n') : 文本

if (工作.includes('自动拉起 QQ 已关闭')) {
  say('已经关过了（能找到标记），这次不动')
  process.exit(0)
}

const 锚 = 'function Ensure-QQRunning {\n'
if (!工作.includes(锚)) {
  say('❌ 没找到 `function Ensure-QQRunning {` 的起点（脚本被改过？）')
  process.exit(1)
}

const 插入 =
  'function Ensure-QQRunning {\n' +
  '    # ⚠️⚠️ 2026-11-30：**自动拉起 QQ 已关闭**（用户要求）。\n' +
  '    #    QQ 被腾讯踢下线时，这个巡检每 10 分钟把 QQ 拉起来一次，它只能停在\n' +
  '    #    登录页 ⇒ 关掉登录窗、进程退出、10 分钟后又被拉起 ⇒ 登录窗一直弹\n' +
  '    #    （实测 23:56:11 / 00:06:11，正好 10 分钟一轮）。\n' +
  '    #    **下面原始逻辑一行没删**，想恢复就把这一行 return 去掉。\n' +
  '    return\n'

let 新 = 工作.replace(锚, 插入)
if (新 === 工作) {
  say('❌ 替换没生效')
  process.exit(1)
}
if (CRLF) 新 = 新.replace(/\n/g, '\r\n')

// 先备份（目录可写；文件 ACL 只给管理员 ⇒ 备份也走同一权限）
try {
  if (!existsSync(备份)) {
    copyFileSync(脚本, 备份)
    say('✓ 已备份原文件 → ' + 备份)
  } else {
    say('（备份已存在，不覆盖）→ ' + 备份)
  }
} catch (e) {
  say('⚠️ 备份失败（继续改）：' + e.message)
}

try {
  writeFileSync(脚本, (有BOM ? '\ufeff' : '') + 新, 'utf8')
  say('✓ 已写入补丁（保留了 ' + (有BOM ? 'BOM' : '无 BOM') + ' / ' + (CRLF ? 'CRLF' : 'LF') + '）')
} catch (e) {
  say('❌ 写入失败：' + e.message + '（大概还是权限问题，确认是管理员跑的）')
  process.exit(1)
}

// 回读确认
try {
  const 回 = readFileSync(脚本, 'utf8')
  say('✓ 回读确认：' + (回.includes('自动拉起 QQ 已关闭') ? '补丁在里面' : '⚠️ 没找到补丁'))
} catch (e) {
  say('⚠️ 回读失败：' + e.message)
}

say('=== 结束 ===')
