/**
 * 抓取卡死渲染进程的 minidump（含栈内存）。
 *
 * 为什么要自己抓而不是用任务管理器：
 * 任务管理器导出的 dump 类型受限，且我们要的是**栈内存**——
 * 上一次用 MiniDumpWithThreadInfo 抓到的 dump 里 `kb` 只能回溯出一帧，
 * 因为线程栈的内存页不在 dump 里。这份脚本按「能回溯调用栈」的最小集合抓：
 *   MiniDumpWithThreadInfo     线程与 TEB（认出哪个是 CrRendererMain）
 *   MiniDumpWithFullMemory     栈与堆内存（能回溯、也能看对象）
 *   MiniDumpWithHandleData     句柄（判断是不是资源泄漏）
 *   MiniDumpWithUnloadedModules 卸载过的模块（V8 JIT 代码所在）
 *
 * 用法：node scripts/dump-hung-renderer.mjs [pid]
 * 不带 pid 时自动挑「内存占用最大的那个 ToolZen 渲染进程」。
 */
import { spawnSync } from 'node:child_process'
import { writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const outputPath = join(tmpdir(), `toolzen-hang-${Date.now()}.dmp`)

/** 列出所有 ToolZen 进程及其类型。 */
function listToolZenProcesses() {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command',
    "Get-CimInstance Win32_Process -Filter \"Name='ToolZen.exe'\" | Select-Object ProcessId,ParentProcessId,WorkingSetSize,CommandLine | ConvertTo-Json -Compress"
  ], { encoding: 'utf8' })
  try {
    const parsed = JSON.parse(String(r.stdout || '[]').trim() || '[]')
    return Array.isArray(parsed) ? parsed : [parsed]
  } catch {
    return []
  }
}

const target = process.argv[2] ? Number(process.argv[2]) : null
let pid = target

if (!pid) {
  const procs = listToolZenProcesses()
  // 只挑渲染进程，并按内存倒序：卡死的那个必然最大。
  const renderers = procs
    .filter((p) => String(p.CommandLine || '').includes('--type=renderer'))
    .sort((a, b) => Number(b.WorkingSetSize || 0) - Number(a.WorkingSetSize || 0))
  if (!renderers.length) {
    console.error('没有找到 ToolZen 渲染进程。请先让插件卡死，再运行本脚本。')
    process.exit(1)
  }
  pid = Number(renderers[0].ProcessId)
  console.log(`自动选中渲染进程 PID ${pid}（内存 ${Math.round(Number(renderers[0].WorkingSetSize || 0) / 1024 / 1024)} MB）`)
  for (const p of renderers.slice(0, 5)) {
    console.log(`  候选 PID ${p.ProcessId}  ${Math.round(Number(p.WorkingSetSize || 0) / 1024 / 1024)} MB`)
  }
}

// 用 C# 的 MiniDumpWriteDump：不需要额外安装工具，Windows 自带 dbghelp.dll。
const csharp = `
using System;
using System.Runtime.InteropServices;
public class DumpWriter {
  [DllImport("dbghelp.dll", SetLastError=true)]
  static extern bool MiniDumpWriteDump(IntPtr hProcess, uint pid, IntPtr hFile, uint dumpType, IntPtr exc, IntPtr misc, IntPtr callback);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")]
  static extern bool CloseHandle(IntPtr h);
  public static string Write(uint pid, string path) {
    // 0x2 FullMemory | 0x4 HandleData | 0x40 ThreadInfo | 0x200 UnloadedModules
    uint type = 0x00000002 | 0x00000004 | 0x00000040 | 0x00000200;
    IntPtr h = OpenProcess(0x1F0FFF, false, pid);
    if (h == IntPtr.Zero) return "OpenProcess 失败，错误码 " + Marshal.GetLastWin32Error();
    try {
      var fs = new System.IO.FileStream(path, System.IO.FileMode.Create);
      try {
        bool ok = MiniDumpWriteDump(h, pid, fs.SafeFileHandle.DangerousGetHandle(), type, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
        if (!ok) return "MiniDumpWriteDump 失败，错误码 " + Marshal.GetLastWin32Error();
        return "OK";
      } finally { fs.Close(); }
    } finally { CloseHandle(h); }
  }
}
`

const ps = `
Add-Type -TypeDefinition @'
${csharp}
'@
$r = [DumpWriter]::Write(${pid}, '${outputPath.replace(/\\/g, '\\\\')}')
Write-Output $r
`

console.log(`正在抓取 PID ${pid} 的 dump → ${outputPath}`)
const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8' })
console.log('结果:', String(result.stdout || '').trim())
if (String(result.stderr || '').trim()) console.error('stderr:', String(result.stderr).trim().slice(0, 500))

if (existsSync(outputPath)) {
  const size = spawnSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Item '${outputPath}').Length`], { encoding: 'utf8' })
  console.log(`✅ dump 已生成：${outputPath}（${Math.round(Number(String(size.stdout).trim()) / 1024 / 1024)} MB）`)
} else {
  console.error('❌ dump 未生成')
  process.exit(1)
}
