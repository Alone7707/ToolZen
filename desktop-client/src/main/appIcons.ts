import { spawn } from 'node:child_process'
// 子进程收尾：Windows 上必须杀进程树，child.kill() 会留下孤儿 PowerShell。
import { killProcessTree } from './childProcess'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export type ApplicationIconSource = {
  /** 图标所在文件（exe、dll 或 ico）的绝对路径。 */
  path: string
  /** 快捷方式登记的图标序号；负值表示按资源 ID 提取，是 Windows 的既定约定。 */
  index: number
}

type IconCacheEntry = {
  /** 提取时源文件的修改时间，用于判断软件升级后图标是否需要重取。 */
  mtimeMs: number
  /** 提取时源文件的大小，与 mtimeMs 一起构成变更指纹。 */
  size: number
}

type IconCacheIndexFile = {
  version: number
  entries: Record<string, IconCacheEntry>
}

/** 缓存索引格式版本；提取策略变更时递增，旧图标会被整体判定为失效。
 *  v2 起改用 PrivateExtractIcons 取高清图标并裁掉透明边框，v1 的 32×32 图标不再复用。
 *  v3 起 .ico 的 PNG 压缩帧不再交给 System.Drawing.Icon（它对这种帧返回噪点且不抛异常），
 *  v2 期间缓存下来的那批「雪花」图标必须整体作废重取——源文件的指纹没变，
 *  不升版本号它们会一直被判定为新鲜，用户永远看不到修复。 */
const iconCacheVersion = 3

/** 单张图标的目标边长。显示尺寸是 48px，128 足以覆盖 2x DPI，
 *  再大只是徒增 PNG 体积与 IPC 传输量。 */
const iconRenderSize = 128

/** 向 Windows 请求的原始图标尺寸。先按大尺寸取再缩小，避免拿到小图标后放大发虚。 */
const iconRequestSize = 256

/** 单个 PowerShell 进程处理的图标数量。分批是为了让首屏图标尽快推送到界面，
 *  同时避免单进程跑太久撞上超时。 */
export const iconExtractionBatchSize = 40

/** 单批提取的超时时间。 */
const iconExtractionTimeoutMs = 60000

let iconCacheDirectory = ''
// 图标缓存根目录，由 initializeApplicationIconCache 注入。
const iconCacheIndex = new Map<string, IconCacheEntry>()
// 已落盘图标的变更指纹。
const iconDataUrlCache = new Map<string, string>()
// 已读入内存的图标 dataURL，避免同一次扫描内重复读盘。
let iconCacheIndexDirty = false
// 索引是否有未落盘的变更。

/**
 * 生成图标缓存键。
 *
 * 路径统一转小写：Windows 路径大小写不敏感，同一个 exe 在不同快捷方式里
 * 可能写成不同大小写，不归一化会导致同一张图标被重复提取。
 */
export function getApplicationIconCacheKey(source: ApplicationIconSource): string {
  return createHash('sha1').update(source.path.toLowerCase() + '|' + source.index).digest('hex')
}

/**
 * 读取图标源文件的变更指纹；文件不存在时返回 null。
 */
function readIconSourceFingerprint(path: string): IconCacheEntry | null {
  try {
    const fileStat = statSync(path)
    // 图标源文件状态。
    return { mtimeMs: Math.round(fileStat.mtimeMs), size: fileStat.size }
  } catch {
    return null
  }
}

/**
 * 缓存索引文件路径。
 */
function getIconCacheIndexPath(): string {
  return join(iconCacheDirectory, 'index.json')
}

/**
 * 单张图标的落盘路径。
 */
function getIconCacheFilePath(cacheKey: string): string {
  return join(iconCacheDirectory, cacheKey + '.png')
}

/**
 * 初始化图标磁盘缓存。
 *
 * 缓存不可用（目录建不出来、索引损坏）时静默降级为纯内存缓存：
 * 图标是锦上添花的东西，不该因为它拖垮应用列表。
 */
export function initializeApplicationIconCache(userDataDirectory: string): void {
  iconCacheDirectory = join(userDataDirectory, 'icon-cache')
  try {
    mkdirSync(iconCacheDirectory, { recursive: true })
  } catch {
    iconCacheDirectory = ''
    return
  }
  try {
    const indexPath = getIconCacheIndexPath()
    // 缓存索引路径。
    if (!existsSync(indexPath)) return
    const parsed = JSON.parse(readFileSync(indexPath, 'utf8')) as IconCacheIndexFile
    // 解析后的缓存索引。
    if (!parsed || parsed.version !== iconCacheVersion || !parsed.entries) return
    for (const [cacheKey, entry] of Object.entries(parsed.entries)) {
      if (entry && typeof entry.mtimeMs === 'number' && typeof entry.size === 'number') iconCacheIndex.set(cacheKey, entry)
    }
  } catch {
    iconCacheIndex.clear()
  }
}

/**
 * 把缓存索引落盘。写失败不抛错，下次启动重新提取即可。
 */
function persistIconCacheIndex(): void {
  if (!iconCacheDirectory || !iconCacheIndexDirty) return
  try {
    const payload: IconCacheIndexFile = { version: iconCacheVersion, entries: Object.fromEntries(iconCacheIndex) }
    // 待落盘的缓存索引。
    writeFileSync(getIconCacheIndexPath(), JSON.stringify(payload), 'utf8')
    iconCacheIndexDirty = false
  } catch {
    // 缓存写失败只影响下次启动的命中率，不影响本次结果。
  }
}

/**
 * 判断缓存中的图标是否仍然对应当前的源文件。
 *
 * 只比对指纹不读图标内容：扫描期要对每个应用问一次，读盘的代价没必要付两遍。
 */
function isIconCacheFresh(cacheKey: string, fingerprint: IconCacheEntry): boolean {
  const cached = iconCacheIndex.get(cacheKey)
  // 索引中登记的指纹。
  if (!cached || cached.mtimeMs !== fingerprint.mtimeMs || cached.size !== fingerprint.size) return false
  return iconDataUrlCache.has(cacheKey) || existsSync(getIconCacheFilePath(cacheKey))
}

/**
 * 读取已缓存的图标；缓存缺失或源文件已变更时返回 undefined。
 */
export function readCachedApplicationIcon(source: ApplicationIconSource): string | undefined {
  const cacheKey = getApplicationIconCacheKey(source)
  // 当前图标缓存键。
  const fingerprint = readIconSourceFingerprint(source.path)
  // 源文件当前指纹。
  if (!fingerprint) return undefined
  if (!isIconCacheFresh(cacheKey, fingerprint)) return undefined
  const memoryHit = iconDataUrlCache.get(cacheKey)
  // 内存中的图标。
  if (memoryHit) return memoryHit
  if (!iconCacheDirectory) return undefined
  try {
    const dataUrl = 'data:image/png;base64,' + readFileSync(getIconCacheFilePath(cacheKey)).toString('base64')
    // 从磁盘读出的图标。
    iconDataUrlCache.set(cacheKey, dataUrl)
    return dataUrl
  } catch {
    // 索引里有记录但文件读不出来，视为未命中，交给下一轮重新提取。
    iconCacheIndex.delete(cacheKey)
    return undefined
  }
}

/**
 * 把主进程通过系统接口取得的应用图标写入统一缓存。
 *
 * macOS 的 .app 与 Linux 的 .desktop 不走 Windows 资源提取脚本，
 * 但仍复用同一套缓存键、源文件指纹和增量推送机制。
 */
export function cacheApplicationIcon(source: ApplicationIconSource, pngBuffer: Buffer): string | undefined {
  if (!source.path || pngBuffer.length === 0) return undefined
  const fingerprint = readIconSourceFingerprint(source.path)
  // 图标源文件当前指纹。
  if (!fingerprint) return undefined
  const cacheKey = getApplicationIconCacheKey(source)
  // 当前图标缓存键。
  const dataUrl = 'data:image/png;base64,' + pngBuffer.toString('base64')
  // 供渲染层直接显示的图标地址。
  iconDataUrlCache.set(cacheKey, dataUrl)
  iconCacheIndex.set(cacheKey, fingerprint)
  iconCacheIndexDirty = true
  if (iconCacheDirectory) {
    try {
      writeFileSync(getIconCacheFilePath(cacheKey), pngBuffer)
    } catch {
      // 磁盘缓存不可写时保留内存结果，本次启动仍可正常显示真实图标。
    }
  }
  persistIconCacheIndex()
  return dataUrl
}

/**
 * 生成 Windows 图标提取脚本。
 *
 * 提取分层：.ico 自己按目录取帧（PNG 帧直接解 PNG，DIB 帧交给 Icon 构造函数）
 * → PrivateExtractIcons（唯一尊重图标序号与资源 ID 的接口）→ SHDefExtractIcon
 * → ExtractAssociatedIcon 兜底。
 * 每一层都用 try 包住，任何一层的失败都只是让位给下一层。
 *
 * 不再走 SHGetFileInfo + IImageList 的 JUMBO 图标：传入的是 exe/dll/ico
 * 本身而不是 .lnk，前几层已能覆盖，多一层 COM interop 只增加编译失败的风险。
 */
function buildIconExtractionScript(): string {
  return `param([string]$InputPath, [string]$OutputDirectory, [string]$ResultPath)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

Add-Type -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class ToolZenIconExtractor
{
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int PrivateExtractIcons(string lpszFile, int nIconIndex, int cxIcon, int cyIcon, IntPtr[] phicon, int[] piconid, int nIcons, uint flags);

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern int SHDefExtractIcon(string pszIconFile, int iIndex, uint uFlags, out IntPtr phiconLarge, out IntPtr phiconSmall, uint nIconSize);

    [DllImport("user32.dll")]
    private static extern bool DestroyIcon(IntPtr hIcon);

    // HICON 转托管位图；无论成败都要销毁句柄，否则批量提取会泄漏 GDI 对象。
    private static Bitmap FromIconHandle(IntPtr handle)
    {
        if (handle == IntPtr.Zero) return null;
        try
        {
            using (Icon icon = Icon.FromHandle(handle)) { return icon.ToBitmap(); }
        }
        catch { return null; }
        finally { DestroyIcon(handle); }
    }

    // 自己按 ICO 目录挑一帧解出来。
    //
    // 不能用 new Icon(path, size, size).ToBitmap() 取 .ico 的帧：帧是 PNG 压缩的时候，
    // System.Drawing.Icon 会照着目录项里写的 planes/bitCount（应用宝写的是 1/32）把 PNG 字节
    // 当成 32bpp 位图的像素来读，于是拿到一整片「雪花」噪点——而且不抛异常，catch 接不住，
    // 后面那些本来正确的取法（PrivateExtractIcons / SHDefExtractIcon）永远轮不上，
    // 噪点就被当成图标写进缓存了。帧的组合不同时它也可能抛 ArgumentOutOfRangeException，
    // 那种情况反而会被 catch 兜住，所以这个坑只在特定帧布局下显形，更难发现。
    // 应用宝（Androws）给每个安卓应用写的 ico 正是 16/32/48/64/128/256 六帧全 PNG + 1/32，
    // 所以从应用宝装的应用必中这一条；经典 DIB 帧的 ico 一直是对的，这里保持它原来的取法。
    private static Bitmap ExtractFromIco(string path, int requestSize)
    {
        byte[] all = System.IO.File.ReadAllBytes(path);
        if (all.Length < 6) return null;
        int frameCount = BitConverter.ToUInt16(all, 4);
        int chosenIndex = -1;
        int chosenSide = -1;
        int largestIndex = -1;
        int largestSide = -1;
        for (int i = 0; i < frameCount; i++)
        {
            int entry = 6 + i * 16;
            if (entry + 16 > all.Length) break;
            // 目录里宽高为 0 表示 256，这是 ICO 格式的既定约定。
            int width = all[entry] == 0 ? 256 : all[entry];
            int height = all[entry + 1] == 0 ? 256 : all[entry + 1];
            int side = Math.Max(width, height);
            if (side > largestSide) { largestSide = side; largestIndex = i; }
            if (side <= requestSize && side > chosenSide) { chosenSide = side; chosenIndex = i; }
        }
        // 一帧都不超过 requestSize 就取最大那帧：宁可让渲染层缩，也不要为了凑尺寸去放大。
        if (chosenIndex < 0) { chosenIndex = largestIndex; chosenSide = largestSide; }
        if (chosenIndex < 0) return null;
        int directoryEntry = 6 + chosenIndex * 16;
        int byteCount = (int)BitConverter.ToUInt32(all, directoryEntry + 8);
        int byteOffset = (int)BitConverter.ToUInt32(all, directoryEntry + 12);
        if (byteCount <= 0 || byteOffset < 0 || byteOffset + byteCount > all.Length) return null;
        bool pngFrame = byteCount >= 8
            && all[byteOffset] == 0x89 && all[byteOffset + 1] == 0x50
            && all[byteOffset + 2] == 0x4E && all[byteOffset + 3] == 0x47;
        if (pngFrame)
        {
            // PNG 帧的帧数据本身就是一张现成的 PNG，直接交给 Bitmap 解。
            byte[] slice = new byte[byteCount];
            Array.Copy(all, byteOffset, slice, 0, byteCount);
            using (System.IO.MemoryStream stream = new System.IO.MemoryStream(slice))
            {
                try { return new Bitmap(stream); } catch { return null; }
            }
        }
        // DIB 帧：Icon 构造函数走得通，按这一帧的边长请求，免得它自己去挑别的帧。
        try { using (Icon icon = new Icon(path, chosenSide, chosenSide)) { return icon.ToBitmap(); } } catch { return null; }
    }

    private static Bitmap ExtractByIndex(string path, int index, int size)
    {
        IntPtr[] handles = new IntPtr[1];
        int[] ids = new int[1];
        int count = PrivateExtractIcons(path, index, size, size, handles, ids, 1, 0);
        if (count <= 0) return null;
        return FromIconHandle(handles[0]);
    }

    private static Bitmap ExtractByShell(string path, int index, int size)
    {
        IntPtr large = IntPtr.Zero;
        IntPtr small = IntPtr.Zero;
        int hr = SHDefExtractIcon(path, index, 0, out large, out small, (uint)size);
        if (hr != 0)
        {
            if (large != IntPtr.Zero) DestroyIcon(large);
            if (small != IntPtr.Zero) DestroyIcon(small);
            return null;
        }
        if (small != IntPtr.Zero) DestroyIcon(small);
        return FromIconHandle(large);
    }

    // 找出非全透明像素的外接矩形。Windows 返回的大尺寸图标常把小图标嵌在
    // 画布一角，不裁掉边框的话高清化反而让图标看起来更小。
    private static Rectangle GetOpaqueBounds(Bitmap bitmap)
    {
        Rectangle full = new Rectangle(0, 0, bitmap.Width, bitmap.Height);
        BitmapData data = bitmap.LockBits(full, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        try
        {
            int stride = Math.Abs(data.Stride);
            byte[] buffer = new byte[stride * bitmap.Height];
            Marshal.Copy(data.Scan0, buffer, 0, buffer.Length);
            int minX = bitmap.Width, minY = bitmap.Height, maxX = -1, maxY = -1;
            for (int y = 0; y < bitmap.Height; y++)
            {
                int row = y * stride;
                for (int x = 0; x < bitmap.Width; x++)
                {
                    if (buffer[row + x * 4 + 3] == 0) continue;
                    if (x < minX) minX = x;
                    if (x > maxX) maxX = x;
                    if (y < minY) minY = y;
                    if (y > maxY) maxY = y;
                }
            }
            if (maxX < 0 || maxY < 0) return full;
            return new Rectangle(minX, minY, maxX - minX + 1, maxY - minY + 1);
        }
        finally { bitmap.UnlockBits(data); }
    }

    // 裁掉透明边框后放进正方形画布居中，并把边长收敛到目标尺寸。
    // 非等比图标由渲染层 object-fit: contain 适配，这里只保证不变形。
    private static Bitmap Normalize(Bitmap source, int targetSize)
    {
        Rectangle bounds = GetOpaqueBounds(source);
        if (bounds.Width <= 0 || bounds.Height <= 0) return null;
        int side = Math.Max(bounds.Width, bounds.Height);
        int canvasSide = Math.Min(side, targetSize);
        double scale = (double)canvasSide / side;
        int drawWidth = Math.Max(1, (int)Math.Round(bounds.Width * scale));
        int drawHeight = Math.Max(1, (int)Math.Round(bounds.Height * scale));
        Bitmap canvas = new Bitmap(canvasSide, canvasSide, PixelFormat.Format32bppArgb);
        using (Graphics graphics = Graphics.FromImage(canvas))
        {
            graphics.Clear(Color.Transparent);
            graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
            graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
            graphics.SmoothingMode = SmoothingMode.HighQuality;
            Rectangle destination = new Rectangle((canvasSide - drawWidth) / 2, (canvasSide - drawHeight) / 2, drawWidth, drawHeight);
            graphics.DrawImage(source, destination, bounds, GraphicsUnit.Pixel);
        }
        return canvas;
    }

    public static bool Save(string path, int index, int requestSize, int targetSize, string outputPath)
    {
        Bitmap raw = null;
        if (path.EndsWith(".ico", StringComparison.OrdinalIgnoreCase))
        {
            try { raw = ExtractFromIco(path, requestSize); } catch { raw = null; }
        }
        if (raw == null) { try { raw = ExtractByIndex(path, index, requestSize); } catch { raw = null; } }
        // 序号取不到时退回第 0 个图标：图标序号失效好过整个应用没有图标。
        if (raw == null && index != 0) { try { raw = ExtractByIndex(path, 0, requestSize); } catch { raw = null; } }
        if (raw == null) { try { raw = ExtractByShell(path, index, requestSize); } catch { raw = null; } }
        if (raw == null)
        {
            try { using (Icon icon = Icon.ExtractAssociatedIcon(path)) { if (icon != null) raw = icon.ToBitmap(); } } catch { raw = null; }
        }
        if (raw == null) return false;
        try
        {
            using (Bitmap normalized = Normalize(raw, targetSize))
            {
                if (normalized == null) return false;
                normalized.Save(outputPath, ImageFormat.Png);
                return true;
            }
        }
        catch { return false; }
        finally { raw.Dispose(); }
    }
}
'@ -ReferencedAssemblies System.Drawing

# 输入输出一律走文件并显式指定 UTF-8：PowerShell 的控制台编码默认跟随系统代码页，
# 用 stdin/stdout 传路径会让中文目录下的应用直接乱码，图标永远取不到。
$items = [System.IO.File]::ReadAllText($InputPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
$succeeded = New-Object System.Collections.ArrayList
foreach ($item in $items) {
  try {
    $outputPath = Join-Path $OutputDirectory ([string]$item.key + '.png')
    if ([ToolZenIconExtractor]::Save([string]$item.path, [int]$item.index, ${iconRequestSize}, ${iconRenderSize}, $outputPath)) {
      [void]$succeeded.Add([string]$item.key)
    }
  } catch {}
}
[System.IO.File]::WriteAllText($ResultPath, (ConvertTo-Json -InputObject @($succeeded) -Compress), (New-Object System.Text.UTF8Encoding($false)))
`
}

/**
 * 运行一次 PowerShell 图标提取，返回成功落盘的缓存键。
 */
async function runIconExtractionBatch(batch: Array<ApplicationIconSource & { key: string }>): Promise<string[]> {
  if (!iconCacheDirectory || batch.length === 0) return []
  const workDirectory = join(iconCacheDirectory, '.tmp')
  // 本次提取的临时工作目录。
  const scriptPath = join(workDirectory, 'extract-icons.ps1')
  // 提取脚本路径。
  const inputPath = join(workDirectory, 'input.json')
  // 图标任务清单路径。
  const resultPath = join(workDirectory, 'result.json')
  // 提取结果路径。
  try {
    mkdirSync(workDirectory, { recursive: true })
    rmSync(resultPath, { force: true })
    // 脚本带中文注释，必须写 BOM：PowerShell 5.1 读无 BOM 的 UTF-8 文件时
    // 按系统代码页解析，中文会把脚本撕成语法错误。
    writeFileSync(scriptPath, '﻿' + buildIconExtractionScript(), 'utf8')
    writeFileSync(inputPath, JSON.stringify(batch.map((item) => ({ key: item.key, path: item.path, index: item.index }))), 'utf8')
  } catch {
    return []
  }

  const finished = await new Promise<boolean>((resolve) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-InputPath', inputPath, '-OutputDirectory', iconCacheDirectory, '-ResultPath', resultPath],
      { windowsHide: true, stdio: 'ignore' }
    )
    // 异步图标提取子进程，避免阻塞全局快捷键所在的主进程事件循环。
    let settled = false
    // 本批是否已经结束。
    const timeoutTimer = setTimeout(() => {
      // 杀进程树：PowerShell 会再拉起宿主进程，只 kill 外壳会留下孤儿
      //（任务管理器里能看到父进程已死、自己还挂着的 powershell.exe）。
      killProcessTree(child)
      if (!settled) { settled = true; resolve(false) }
    }, iconExtractionTimeoutMs)

    child.on('error', () => {
      if (settled) return
      settled = true
      clearTimeout(timeoutTimer)
      resolve(false)
    })
    child.on('close', () => {
      if (settled) return
      settled = true
      clearTimeout(timeoutTimer)
      resolve(true)
    })
  })
  if (!finished) return []

  try {
    // 退出码非 0 也照读结果：脚本可能提取成功了一部分才出错，
    // 已经落盘的图标没有理由丢掉。
    if (!existsSync(resultPath)) return []
    const parsed = JSON.parse(readFileSync(resultPath, 'utf8')) as unknown
    // 解析后的成功键列表。
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string')
  } catch {
    // 结果文件损坏时按整批失败处理，下次扫描会重试。
    return []
  }
}

/**
 * 批量提取应用图标，返回缓存键到 dataURL 的映射。
 *
 * 只提取未缓存或源文件已变更的图标；调用方负责分批，
 * 每批返回后即可推送到界面，让图标渐进补齐而不是等到全部就绪。
 */
export async function extractApplicationIcons(sources: ApplicationIconSource[]): Promise<Map<string, string>> {
  const extracted = new Map<string, string>()
  // 本次提取到的图标。
  if (!iconCacheDirectory) return extracted
  const pending = new Map<string, ApplicationIconSource & { key: string; fingerprint: IconCacheEntry }>()
  // 待提取任务，按缓存键去重，避免同一张图标在一批里被提取多次。
  for (const source of sources) {
    if (!source.path) continue
    const key = getApplicationIconCacheKey(source)
    if (pending.has(key)) continue
    const fingerprint = readIconSourceFingerprint(source.path)
    // 源文件当前指纹；文件不存在就没有提取的必要。
    if (!fingerprint) continue
    // 缓存仍然新鲜就跳过：调用方通常已经过滤过一轮，这里再挡一次，
    // 让这个函数单独调用时也不会做无谓的重复提取。
    if (isIconCacheFresh(key, fingerprint)) continue
    pending.set(key, { ...source, key, fingerprint })
  }
  if (pending.size === 0) return extracted

  const succeededKeys = await runIconExtractionBatch(Array.from(pending.values()))
  // 本批成功落盘的缓存键。
  for (const cacheKey of succeededKeys) {
    const task = pending.get(cacheKey)
    // 对应的提取任务。
    if (!task) continue
    try {
      const dataUrl = 'data:image/png;base64,' + readFileSync(getIconCacheFilePath(cacheKey)).toString('base64')
      // 刚落盘的图标。
      iconDataUrlCache.set(cacheKey, dataUrl)
      iconCacheIndex.set(cacheKey, task.fingerprint)
      iconCacheIndexDirty = true
      extracted.set(cacheKey, dataUrl)
    } catch {
      continue
    }
  }
  persistIconCacheIndex()
  return extracted
}

/**
 * 把一批图标源按提取批次切分。
 */
export function chunkIconSources(sources: ApplicationIconSource[], batchSize: number): ApplicationIconSource[][] {
  const batches: ApplicationIconSource[][] = []
  // 切分后的批次。
  for (let offset = 0; offset < sources.length; offset += batchSize) batches.push(sources.slice(offset, offset + batchSize))
  return batches
}
