import { spawnSync, type ChildProcess } from 'node:child_process'

/**
 * 子进程收尾工具。
 *
 * 存在的理由只有一个：**`child.kill()` 在 Windows 上杀不干净**。
 *
 * `spawn('powershell.exe', ...)` 起的是 PowerShell 外壳，它会再拉起自己的宿主进程；
 * `kill()` 默认只发终止信号给外壳，子进程常常活下来变成孤儿——父进程已经退出、
 * 自己还在跑，任务管理器里就是一堆没有归属的 powershell.exe。
 * 宿主里读剪贴板文件（`readWindowsClipboardFilePaths`）与提取应用图标
 * （`appIcons.runIconExtractionBatch`）都会起 PowerShell，两处都踩得到。
 *
 * `taskkill /T` 杀的是整棵进程树，这是 Windows 上唯一可靠的做法。
 * 仓库里的烟测脚本一直这么干（`scripts/*.mjs` 里 20 多处），只是生产代码漏了。
 */

/**
 * 终止一个子进程及其整棵进程树。
 *
 * 同步执行且吞掉所有异常：调用点都在超时兜底或 finally 里，
 * 那里最不需要的就是「杀一个已经死掉的进程」再抛一次错。
 */
export function killProcessTree(child: ChildProcess | null | undefined): void {
  if (!child || child.pid == null) return
  if (process.platform === 'win32') {
    try {
      // /T 连同子进程一起终止，/F 强制。不带 /F 时 PowerShell 可能弹确认而不退。
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
      return
    } catch {
      // taskkill 本身起不来（极罕见）时退回普通 kill，聊胜于无。
    }
  }
  try {
    child.kill('SIGKILL')
  } catch {
    // 进程已经退出，忽略。
  }
}
