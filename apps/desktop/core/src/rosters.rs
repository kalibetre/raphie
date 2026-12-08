//! The last bot list each Raphie gave, kept on this computer so its bots
//! still show, offline, while it cannot be reached. Mirrors the web's
//! `runtime-roster.ts`, which keeps its copy in the browser.
//!
//! Only what the roster draws is kept: a bot's name, description and
//! colour. The rest of a profile comes from the runtime when it answers.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::contracts::BotProfile;
use crate::flavor::Flavor;

/// One bot as the roster shows it.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct RosterBot {
    id: String,
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    color: Option<String>,
}

/// Every Raphie's last bot list, by origin.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(transparent)]
pub struct RosterCopies {
    origins: HashMap<String, Vec<RosterBot>>,
}

impl RosterCopies {
    /// `<config dir>/raphie-desktop/rosters.json`, beside the settings.
    pub fn default_path() -> Option<PathBuf> {
        Some(
            dirs::config_dir()?
                .join(Flavor::current().config_folder())
                .join("rosters.json"),
        )
    }

    /// A missing or unreadable file is simply empty: the roster then waits
    /// for the runtime, as it did before there were copies.
    pub fn load(path: &Path) -> RosterCopies {
        std::fs::read(path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let json = serde_json::to_vec_pretty(self).map_err(std::io::Error::other)?;
        std::fs::write(path, json)
    }

    /// The bots `origin` last listed, as profiles with only what the roster
    /// needs; empty if it never listed any.
    pub fn bots(&self, origin: &str) -> Vec<BotProfile> {
        let Some(bots) = self.origins.get(origin) else {
            return Vec::new();
        };
        bots.iter()
            // Every other field of a profile has a default.
            .filter_map(|bot| serde_json::to_value(bot).ok())
            .filter_map(|value| serde_json::from_value(value).ok())
            .collect()
    }

    /// Keeps what `origin` just listed. Returns true when that changed the
    /// copy, so it is worth saving.
    pub fn keep(&mut self, origin: &str, bots: &[BotProfile]) -> bool {
        let next: Vec<RosterBot> = bots
            .iter()
            .map(|bot| RosterBot {
                id: bot.id.clone(),
                name: bot.name.clone(),
                description: bot.description.clone(),
                color: bot.color.clone(),
            })
            .collect();
        if self.origins.get(origin) == Some(&next) {
            return false;
        }
        self.origins.insert(origin.to_owned(), next);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bot(id: &str, name: &str) -> BotProfile {
        serde_json::from_value(serde_json::json!({
            "id": id,
            "name": name,
            "description": "Helps",
            "color": "#b5c99b",
            "personality": "Long and private",
            "instructions": "Not kept",
        }))
        .unwrap()
    }

    #[test]
    fn keeps_each_raphies_roster_and_only_what_the_roster_draws() {
        let mut copies = RosterCopies::default();
        assert!(copies.bots("https://a").is_empty());
        assert!(copies.keep("https://a", &[bot("b-1", "Raphie")]));
        assert!(
            !copies.keep("https://a", &[bot("b-1", "Raphie")]),
            "unchanged"
        );
        copies.keep("https://b", &[bot("b-2", "Research")]);
        let kept = copies.bots("https://a");
        assert_eq!(kept.len(), 1);
        assert_eq!(
            (kept[0].name.as_str(), kept[0].color.as_deref()),
            ("Raphie", Some("#b5c99b"))
        );
        assert!(kept[0].personality.is_empty() && kept[0].instructions.is_empty());
        assert_eq!(copies.bots("https://b")[0].id, "b-2");
    }

    #[test]
    fn round_trips_and_tolerates_a_missing_or_broken_file() {
        let dir = std::env::temp_dir().join(format!("raphie-rosters-{}", std::process::id()));
        let path = dir.join("rosters.json");
        assert_eq!(RosterCopies::load(&path), RosterCopies::default());
        let mut copies = RosterCopies::default();
        copies.keep("https://a", &[bot("b-1", "Raphie")]);
        copies.save(&path).unwrap();
        assert_eq!(RosterCopies::load(&path), copies);
        std::fs::write(&path, "not json").unwrap();
        assert_eq!(RosterCopies::load(&path), RosterCopies::default());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
