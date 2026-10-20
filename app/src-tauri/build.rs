fn main() {
    // tauri-build 的 Windows 图标嵌入（tauri-winres）不会为 icons/icon.ico 声明
    // rerun-if-changed，而它又声明了其它路径（配置/资源），cargo 便只在那些路径
    // 变化时才重跑本脚本 → 换图标后增量编译会一直复用旧 .res，新图标嵌不进去。
    // 这里补上图标目录的依赖（改动 build.rs 本身也会触发重跑）。
    println!("cargo:rerun-if-changed=icons");
    tauri_build::build()
}
