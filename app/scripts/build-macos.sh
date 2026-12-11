#!/bin/bash
# Scrinova macOS 构建（在 macOS 上执行；产物 target/release/bundle/ 下）
#
# 背景：Tauri 的 .app bundle 只放主二进制（default-run = scrinova），
# 不会自动携带 scrinova-host（Native Messaging 宿主）与 scrinova-mcp（MCP Server）。
# 本脚本先编译全部 bin，把两个附属 bin 复制到 src-tauri/macos-resources/
# （tauri.macos.conf.json 的 bundle.resources 会把它们放进 .app 的 Contents/Resources/），
# 再跑 tauri build 完成 bundle。
#
# 用法：bash scripts/build-macos.sh
# 前置：Xcode Command Line Tools + Node + Rust（stable）已安装。
set -euo pipefail
cd "$(dirname "$0")/.."   # app/

echo "==> [1/3] 前端构建"
npm run build

echo "==> [2/3] 编译 Rust（含 scrinova-host 宿主 / scrinova-mcp MCP Server）并复制进 bundle 资源目录"
pushd src-tauri
cargo build --release --features custom-protocol
mkdir -p macos-resources
cp target/release/scrinova-host macos-resources/scrinova-host
chmod +x macos-resources/scrinova-host
cp target/release/scrinova-mcp macos-resources/scrinova-mcp
chmod +x macos-resources/scrinova-mcp
popd

echo "==> [3/3] tauri build（增量编译 + 打 .app/.dmg）"
npm run tauri build

echo "完成：src-tauri/target/release/bundle/{dmg,macos}/ 下为产物"
