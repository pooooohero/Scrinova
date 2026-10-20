//! GitHub Releases 更新检查（轻量方案）：
//! 只比较版本号 + 给出下载页链接，不做自动下载安装（用户从 Releases 页下载 NSIS 覆盖装，
//! 数据在 %APPDATA%，升级不丢）。私有仓库需配置 GitHub PAT（DEK 加密存 meta）。

use serde::Serialize;

/// GitHub 仓库（owner/name）
pub const REPO: &str = "pooooohero/Scrinova";

#[derive(Serialize)]
pub struct UpdateInfo {
    /// 当前运行的版本
    pub current: String,
    /// 是否有更新
    pub available: bool,
    /// 远端最新版本号（未配置 / 检查失败时为 null）
    pub latest: Option<String>,
    /// Releases 下载页
    pub url: Option<String>,
    /// 面向用户的一句话说明（未配置 / 网络失败原因）
    pub note: String,
    /// 是否已配置 GitHub Token（私有仓库访问用）
    pub token_set: bool,
}

pub fn check(current: &str, token: &str) -> UpdateInfo {
    if REPO.is_empty() {
        return UpdateInfo {
            current: current.into(),
            available: false,
            latest: None,
            url: None,
            note: "更新源未配置".into(),
            token_set: !token.is_empty(),
        };
    }
    let api_url = format!("https://api.github.com/repos/{REPO}/releases/latest");
    match fetch_latest(&api_url, token) {
        Ok((tag, html_url)) => {
            let latest = tag.trim().trim_start_matches(['v', 'V']).to_string();
            let available = parse_ver(&latest) > parse_ver(current);
            UpdateInfo {
                current: current.into(),
                available,
                latest: Some(latest),
                url: Some(html_url),
                note: String::new(),
                token_set: !token.is_empty(),
            }
        }
        Err(e) => UpdateInfo {
            current: current.into(),
            available: false,
            latest: None,
            url: None,
            note: e,
            token_set: !token.is_empty(),
        },
    }
}

fn fetch_latest(api_url: &str, token: &str) -> Result<(String, String), String> {
    let config = ureq::Agent::config_builder()
        .timeout_global(Some(std::time::Duration::from_secs(10)))
        .build();
    let mut req = ureq::Agent::new_with_config(config)
        .get(api_url)
        .header("User-Agent", "Scrinova-Updater")
        .header("Accept", "application/vnd.github+json");
    if !token.is_empty() {
        req = req.header("Authorization", &format!("Bearer {}", token.trim()));
    }
    let resp = match req.call() {
        Ok(r) => r,
        // ureq 3：非 2xx 会走 Err(StatusCode)，404 单独解释（私有仓库 / 无 Release）
        Err(ureq::Error::StatusCode(404)) => {
            return Err(if token.is_empty() {
                "仓库不可访问（404）：私有仓库请先在下方配置 GitHub Token".into()
            } else {
                "仓库不可访问（404）：请检查仓库是否存在、Token 是否有该仓库读取权限，以及是否已发布正式 Release".into()
            });
        }
        Err(ureq::Error::StatusCode(code)) => {
            return Err(format!("GitHub 返回 HTTP {}", code));
        }
        Err(e) => return Err(format!("无法连接 GitHub：{e}")),
    };
    if resp.status() != 200 {
        return Err(format!("GitHub 返回 HTTP {}", resp.status()));
    }
    let body = resp
        .into_body()
        .read_to_string()
        .map_err(|e| format!("读取响应失败：{e}"))?;
    let v: serde_json::Value = serde_json::from_str(&body).map_err(|e| format!("解析响应失败：{e}"))?;
    let tag = v["tag_name"]
        .as_str()
        .ok_or("响应缺少 tag_name")?
        .to_string();
    let html = v["html_url"].as_str().unwrap_or_default().to_string();
    Ok((tag, html))
}

/// "v1.2.3" / "1.2.3" → (1, 2, 3)；缺失或非数字的段按 0 处理
fn parse_ver(s: &str) -> (u64, u64, u64) {
    let s = s.trim().trim_start_matches(['v', 'V']);
    let mut out = [0u64; 3];
    for (i, part) in s.split('.').take(3).enumerate() {
        out[i] = part.trim().parse().unwrap_or(0);
    }
    (out[0], out[1], out[2])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ver_compare() {
        assert!(parse_ver("1.1.0") > parse_ver("1.0.0"));
        assert!(parse_ver("1.0") <= parse_ver("1.0.0"));
        assert!(parse_ver("2.0.0") > parse_ver("1.9.9"));
        assert_eq!(parse_ver("2.0"), (2, 0, 0));
        assert_eq!(parse_ver("1.0.0.1"), (1, 0, 0));
        assert_eq!(parse_ver("v1.0.0"), (1, 0, 0));
    }
}
