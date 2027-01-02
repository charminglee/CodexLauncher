use std::path::Path;
use std::time::{Duration, Instant, UNIX_EPOCH};
use std::{env, fs};

use anyhow::{Result, bail};
use serde_json::Value;
use windows::Win32::System::RestartManager::RM_UNIQUE_PROCESS;

use crate::desktop;

#[cfg(test)]
#[path = "tests/update.rs"]
mod tests;

#[derive(Clone, Copy, PartialEq)]
pub struct Source {
    process: RM_UNIQUE_PROCESS,
    version: [u16; 4],
}

#[derive(Debug, PartialEq)]
pub enum Event {
    Installing,
    Settled,
}

impl Source {
    pub fn current() -> Result<Self> {
        let [process] = *desktop::instances()?.as_slice() else {
            bail!("无法确定唯一的 Codex 更新实例。");
        };
        Ok(Self {
            process,
            version: desktop::package_version(Some(process.dwProcessId))?,
        })
    }

    pub fn handed_off(self) -> bool {
        let Some(local) = env::var_os("LOCALAPPDATA") else {
            return false;
        };
        let attempts = Path::new(&local)
            .join("Packages")
            .join(desktop::FAMILY)
            .join(r"LocalCache\Roaming\Codex\web\Codex\windows-updates")
            .join(desktop::FAMILY)
            .join("attempts");
        let now = UNIX_EPOCH.elapsed().unwrap_or_default().as_millis() as u64;
        self.recent_handoff(&attempts, now).unwrap_or(false)
    }

    fn recent_handoff(self, directory: &Path, now: u64) -> Option<bool> {
        // 原生更新器以接受时间命名文件，后一次取消或失败必须覆盖之前的交接记录。
        let (_, path) = fs::read_dir(directory)
            .ok()?
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name().into_string().ok()?;
                let (timestamp, _) = name.strip_suffix(".source.json")?.split_once('-')?;
                Some((timestamp.parse::<u64>().ok()?, entry.path()))
            })
            .max()?;
        let record: Value = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
        let attempt = &record["attempt"];
        let [major, minor, build, revision] = self.version;
        let age = now.checked_sub(attempt["handoffAtMs"].as_u64()?)?;
        Some(
            age <= 90_000
                && attempt["family"] == desktop::FAMILY
                && attempt["trigger"] == "user"
                && attempt["from"] == format!("{major}.{minor}.{build}.{revision}")
                && matches!(
                    record["outcome"].as_str()?,
                    "handoff" | "already-installed" | "restart-required" | "unresolved"
                ),
        )
    }
}

pub struct Pending {
    pub source: Source,
    deadline:   Instant,
    exited:     Option<Instant>,
}

#[derive(Debug, PartialEq)]
pub enum Action {
    Wait,
    Reconnect,
    Expired,
}

impl Pending {
    pub fn new(source: Source) -> Self {
        Self {
            source,
            deadline: Instant::now() + Duration::from_secs(600),
            exited: None,
        }
    }

    pub fn settled(&mut self, now: Instant) {
        // 成功请求重启时也可能先收到 ready，留出原生进程完成退出所需的时间。
        if self.exited.is_none() {
            self.deadline = self.deadline.min(now + Duration::from_secs(15));
        }
    }

    pub fn poll(
        &mut self,
        now: Instant,
        instances: &[RM_UNIQUE_PROCESS],
        registered: impl FnOnce() -> Option<[u16; 4]>,
    ) -> Action {
        if now >= self.deadline {
            return Action::Expired;
        }
        if instances.contains(&self.source.process) {
            return Action::Wait;
        }
        let exited = self.exited.get_or_insert_with(|| {
            self.deadline = now + Duration::from_secs(90);
            now
        });
        // 商店可能正在激活带 --codex-update-attempt 的新进程，避免与它同时启动。
        if instances.is_empty() && now.duration_since(*exited) < Duration::from_secs(1) {
            return Action::Wait;
        }
        // MSIX 部署可能先关闭旧进程，再完成新版注册。只允许启动已确认的新版本。
        if registered().is_some_and(|version| version > self.source.version) {
            Action::Reconnect
        } else {
            Action::Wait
        }
    }
}
