#!/usr/bin/env bash

set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# 脚本及默认安装包所在目录。
package_arch="x64"
# 当前 Mac 对应的安装包架构。
input_path="${1:-}"
# 用户指定的 DMG 或 APP 路径。
mount_dir=""
# DMG 的临时只读挂载目录。
source_app=""
# 准备复制的 AToolBox 应用目录。
install_dir="${HOME}/Applications"
# 无需管理员权限的当前用户应用目录。
destination_app="${install_dir}/AToolBox.app"
# 解除隔离并执行临时签名后的应用路径。

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "此脚本只能在 macOS 上运行。" >&2
  exit 1
fi

if [[ "$(uname -m)" == "arm64" ]]; then
  package_arch="arm64"
fi

if [[ -z "${input_path}" ]]; then
  shopt -s nullglob
  package_candidates=("${script_dir}"/AToolBox-*-"${package_arch}".dmg)
  # 与当前 Mac 架构匹配的 DMG 候选文件。
  shopt -u nullglob

  if [[ "${#package_candidates[@]}" -ne 1 ]]; then
    echo "未找到唯一的 ${package_arch} DMG，请将脚本与安装包放在同一目录，或传入安装包路径。" >&2
    exit 1
  fi
  input_path="${package_candidates[0]}"
fi

if [[ ! -e "${input_path}" ]]; then
  echo "安装包不存在：${input_path}" >&2
  exit 1
fi

# 卸载并清理脚本创建的临时 DMG 挂载目录。
cleanup_mount() {
  if [[ -n "${mount_dir}" && -d "${mount_dir}" ]]; then
    hdiutil detach "${mount_dir}" -quiet >/dev/null 2>&1 || true
    rmdir "${mount_dir}" >/dev/null 2>&1 || true
  fi
}

trap cleanup_mount EXIT

case "${input_path}" in
  *.dmg|*.DMG)
    mount_dir="$(mktemp -d "${TMPDIR:-/tmp}/atoolbox-install.XXXXXX")"
    hdiutil attach "${input_path}" -nobrowse -readonly -mountpoint "${mount_dir}" -quiet
    source_app="$(find "${mount_dir}" -maxdepth 2 -type d -name "AToolBox.app" -print -quit)"
    ;;
  *.app|*.APP)
    source_app="${input_path}"
    ;;
  *)
    echo "仅支持 AToolBox 的 .dmg 或 .app 文件。" >&2
    exit 1
    ;;
esac

if [[ -z "${source_app}" || ! -d "${source_app}" ]]; then
  echo "安装包中未找到 AToolBox.app。" >&2
  exit 1
fi

mkdir -p "${install_dir}"
rm -rf "${destination_app}"
ditto "${source_app}" "${destination_app}"
xattr -cr "${destination_app}"
codesign --force --deep --sign - "${destination_app}"
open "${destination_app}"

echo "AToolBox 已安装到 ${destination_app}，隔离属性已移除并完成本机临时签名。"
