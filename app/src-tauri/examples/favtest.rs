//! 开发诊断：直接调用 favicon 抓取逻辑，验证某个站点能否取到图标。
//! 用法：cargo run --release --example favtest -- https://www.baidu.com https://www.qq.com
//! （放 examples/ 而不是 src/bin/：避免被 tauri CLI 当作应用二进制打进安装包）
//!
//! 存在的意义：图标抓取依赖网络，且失败是静默的（前端回退首字母），
//! 出问题时没法从 UI 判断是「没网络」「路径不对」还是「解析失败」。

#[path = "../src/favicon.rs"]
mod favicon;

use std::path::Path;

fn main() {
    // 用临时目录当缓存，不污染真实数据目录
    favicon::init_cache_dir(Path::new("."));
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.is_empty() {
        eprintln!("用法: favtest <url> [url...]");
        std::process::exit(1);
    }
    for u in args {
        match favicon::fetch(&u) {
            Ok(Some(d)) => {
                let head: String = d.chars().take(30).collect();
                println!("OK   {u}  ({} 字节, {head}…)", d.len());
            }
            Ok(None) => println!("MISS {u}  （没找到可用图标）"),
            Err(e) => println!("ERR  {u}  {e}"),
        }
    }
}
