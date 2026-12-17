use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::time::SystemTime;

use anyhow::Result;

#[derive(Default)]
pub struct Watcher {
    applied: HashMap<String, (SystemTime, u64)>,
    last: HashMap<String, (SystemTime, u64)>,
}

impl Watcher {
    pub fn scan(
        &mut self,
        directory: &Path,
        initialize: bool,
        mut evaluate: impl FnMut(&str, Option<&str>) -> Result<()>,
    ) -> Result<()> {
        let mut current = HashMap::new();
        for entry in fs::read_dir(directory)? {
            let entry = entry?;
            if !entry
                .path()
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("js"))
            {
                continue;
            }
            let metadata = entry.metadata()?;
            if metadata.is_file() {
                let name = entry
                    .file_name()
                    .into_string()
                    .map_err(|_| anyhow::anyhow!("插件文件名无效"))?;
                current.insert(name, (metadata.modified()?, metadata.len()));
            }
        }

        // 连续两次扫描一致再替换，避开编辑器分步写入和临时重命名。
        let mut removed = Vec::new();
        for name in self.applied.keys() {
            if !current.contains_key(name) && (initialize || !self.last.contains_key(name)) {
                evaluate(name, None)?;
                removed.push(name.clone());
            }
        }
        for name in removed {
            self.applied.remove(&name);
        }
        let mut changes: Vec<_> = current
            .iter()
            .filter(|(name, revision)| {
                initialize || (self.applied.get(*name) != Some(revision) && self.last.get(*name) == Some(revision))
            })
            .collect();
        changes.sort_by_cached_key(|(name, _)| name.to_lowercase());
        for (name, revision) in changes {
            match fs::read_to_string(directory.join(name)) {
                Ok(source) => evaluate(name, Some(&source))?,
                Err(error) => {
                    super::log(&format!("{name}: {error}"));
                    continue;
                },
            }
            self.applied.insert(name.clone(), *revision);
        }
        self.last = current;
        Ok(())
    }
}

pub fn expression(name: &str, source: Option<&str>) -> Result<String> {
    let install = match source {
        Some(source) => format!("async (onDispose) => {{\n{source}\n}}"),
        None => "null".to_owned(),
    };
    Ok(format!(
        "({})({}, {install})",
        include_str!("plugin.js"),
        serde_json::to_string(name)?
    ))
}
