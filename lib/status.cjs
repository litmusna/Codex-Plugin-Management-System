'use strict'

const timeoutMs = 90_000
const labels = Object.freeze({
  disabled:'已禁用', pending:'待下次启动', loading:'加载中', running:'运行中',
  timeout:'加载超时', failed:'加载失败', exited:'已退出', invalid:'配置异常', stopping:'正在停用'
})

// The panel can be upgraded while the previous manager is still running.
// Its session file contained free-form diagnostics instead of state codes.
function sessionState(actual) {
  if (!actual) return
  if (['loading','running','timeout','failed','exited','stopping'].includes(actual.state)) return actual.state
  if (actual.running) return 'running'
  if (!actual.error) return
  if (/超时|timed?\s*out/i.test(actual.error)) return 'timeout'
  return /退出|exited/i.test(actual.error) ? 'exited' : 'failed'
}

// Never display a free-form adapter error. The state refers to this session,
// while enabled describes the saved choice for the next launch.
function describe(row, actual) {
  const state = sessionState(actual) ||
    (!row.ready || row.error ? 'invalid' : row.enabled ? 'pending' : 'disabled')
  let detail = ''
  switch (state) {
    case 'running':
      if (actual?.stopFailed) detail = '仍在运行，已取消自动启动。请保存工作后手动退出或再次关闭。'
      break
    case 'timeout':
      detail = actual?.timeoutMs > 0
        ? '启动后 ' + Math.ceil(actual.timeoutMs / 1000) + ' 秒内未确认就绪'
        : '未在规定时间内确认就绪'
      break
    case 'failed':
      detail = ({
        interface:'本次无法连接桌面接口，已保留下次启动设置',
        changed:'启动时文件有变化，请重新扫描',
        duplicate:'已有用量插件正在运行或切换，请先停用原插件',
        dependency:'未找到所需的运行环境',
        missing:'找不到启动文件',
        denied:'没有权限启动程序'
      })[actual?.reason] || '未能完成加载，详情见管理器日志'
      break
    case 'exited':
      if (actual?.reason === 'endpoint') detail = '桌面连接中断，程序已退出'
      else if (actual?.reason === 'lease') detail = '会话标记丢失，程序已退出'
      else detail = actual?.beforeReady ? '程序在就绪前退出' : '程序已停止运行'
      if (Number.isInteger(actual?.exitCode)) detail += '（退出码 ' + actual.exitCode + '）'
      break
  }
  const other=state==='invalid' && ['codex','skill','mcp','extension'].includes(row.kind)
  const statusText = other ? '需单独安装' : state === 'loading' && actual?.reconnecting ? '重新连接中' : labels[state]
  return {state, statusText, running:state === 'running',
    error:[detail, row.error].filter(Boolean).join('。')}
}

module.exports = { timeoutMs, describe }
