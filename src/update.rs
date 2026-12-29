use std::time::{Duration, Instant};

use anyhow::{Result, bail};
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
}

pub struct Pending {
    pub source: Source,
    deadline:   Instant,
    exited:     bool,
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
            exited: false,
        }
    }

    pub fn settled(&mut self, now: Instant) {
        // 成功请求重启时也可能先收到 ready，留出原生进程完成退出所需的时间。
        if !self.exited {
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
        if !self.exited {
            self.exited = true;
            self.deadline = now + Duration::from_secs(90);
        }
        // MSIX 部署可能先关闭旧进程，再完成新版注册。只允许启动已确认的新版本。
        if registered().is_some_and(|version| version > self.source.version) {
            Action::Reconnect
        } else {
            Action::Wait
        }
    }
}
