#!/usr/bin/env python3
"""生成 Tauri updater 的 latest.json（发布新版时随 Release 资产上传）。

用法：
  python scripts/gen-latest-json.py [--bundle-dir <path>] [--out <path>] [--notes "..."]

默认 bundle 目录：src-tauri/target/release/bundle（相对本脚本上级的 app/）
默认输出：<repo>/release/latest.json

扫描 bundle 目录中的更新工件并生成对应平台条目：
  - nsis/*-setup.exe + 同名 .sig          → windows-x86_64
  - macos/*.app.tar.gz + 同名 .sig        → darwin-aarch64 / darwin-x86_64（按文件名判断）

产物 URL 指向 GitHub Release 资产（tag 形如 v1.0.3），签名取 .sig 文件内容原文。
注意事项：
  - 构建时必须设置 TAURI_SIGNING_PRIVATE_KEY（签名私钥），否则没有 .sig 文件
  - 私钥位于 ~/.tauri/scrinova.key（不入库）；无密码，TAURI_SIGNING_PRIVATE_KEY_PASSWORD 置空串
  - 上传 latest.json 后，已安装用户的应用内更新即可发现新版本
"""

import argparse
import datetime
import json
import sys
from pathlib import Path

REPO = "pooooohero/Scrinova"
APP_DIR = Path(__file__).resolve().parent.parent


def read_version() -> str:
    conf = APP_DIR / "src-tauri" / "tauri.conf.json"
    data = json.loads(conf.read_text(encoding="utf-8"))
    return data["version"]


def find_artifacts(bundle_dir: Path):
    """扫描 bundle 目录，返回 [(platform_key, artifact_path, sig_path)]"""
    out = []
    nsis = bundle_dir / "nsis"
    if nsis.is_dir():
        for sig in sorted(nsis.glob("*.exe.sig")):
            exe = sig.with_suffix("")
            out.append(("windows-x86_64", exe, sig))
    macos = bundle_dir / "macos"
    if macos.is_dir():
        for sig in sorted(macos.glob("*.app.tar.gz.sig")):
            tar = sig.with_suffix("")  # 去掉 .sig → *.app.tar.gz
            name = tar.name.lower()
            # universal 可同时服务两种架构；否则按文件名里的 arch 判断
            if "universal" in name:
                out.append(("darwin-aarch64", tar, sig))
                out.append(("darwin-x86_64", tar, sig))
            elif "aarch64" in name:
                out.append(("darwin-aarch64", tar, sig))
            else:
                out.append(("darwin-x86_64", tar, sig))
    return out


def asset_url(version: str, artifact: Path) -> str:
    tag = f"v{version}"
    return f"https://github.com/{REPO}/releases/download/{tag}/{artifact.name}"


def main() -> int:
    ap = argparse.ArgumentParser(description="生成 Tauri updater latest.json")
    ap.add_argument(
        "--bundle-dir",
        default=str(APP_DIR / "src-tauri" / "target" / "release" / "bundle"),
        help="tauri bundle 产物目录（默认 src-tauri/target/release/bundle）",
    )
    ap.add_argument("--out", default=str(APP_DIR.parent / "release" / "latest.json"), help="输出文件路径")
    ap.add_argument("--notes", default="", help="本次更新说明（写入 notes 字段；空则留空）")
    args = ap.parse_args()

    version = read_version()
    bundle_dir = Path(args.bundle_dir)
    artifacts = find_artifacts(bundle_dir)
    if not artifacts:
        print(f"错误：{bundle_dir} 下没有找到任何更新工件（*.exe / *.app.tar.gz 及对应 .sig）", file=sys.stderr)
        print("请先用 tauri build 完成签名构建（需设置 TAURI_SIGNING_PRIVATE_KEY）", file=sys.stderr)
        return 1

    platforms = {}
    for key, artifact, sig in artifacts:
        if not artifact.exists():
            print(f"警告：工件缺失 {artifact}，跳过 {key}", file=sys.stderr)
            continue
        if not sig.exists():
            print(f"警告：签名缺失 {sig}，跳过 {key}", file=sys.stderr)
            continue
        platforms[key] = {
            "signature": sig.read_text(encoding="utf-8").strip(),
            "url": asset_url(version, artifact),
        }

    now = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0)
    manifest = {
        "version": version,
        "notes": args.notes,
        "pub_date": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "platforms": platforms,
    }

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print(f"已生成 {out}")
    for key, plat in platforms.items():
        print(f"  {key}: {Path(plat['url']).name}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
