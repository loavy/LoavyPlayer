//! A start-up check used by the release builds' automatic tests.
//!
//! `loavy-player --self-test <report.json> [samples folder]` opens Loavy as
//! usual, lets the interface check that it can start, read its library and
//! play the audio files in the samples folder through its real player, writes
//! what it found to the report and quits. Without the flag nothing changes.

use std::path::PathBuf;
use std::sync::OnceLock;

use serde::Serialize;
use tauri::AppHandle;

struct SelfTest {
    report: PathBuf,
    samples: Option<PathBuf>,
}

static SELF_TEST: OnceLock<Option<SelfTest>> = OnceLock::new();

fn config() -> Option<&'static SelfTest> {
    SELF_TEST
        .get_or_init(|| {
            let mut args = std::env::args_os().skip(1);
            while let Some(arg) = args.next() {
                if arg == "--self-test" {
                    let report = PathBuf::from(args.next()?);
                    let samples = args.next().map(PathBuf::from);
                    return Some(SelfTest { report, samples });
                }
            }
            None
        })
        .as_ref()
}

/// True when Loavy was started for the automatic test.
pub fn active() -> bool {
    config().is_some()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SelfTestPlan {
    /// Audio files to play, from the samples folder.
    samples: Vec<String>,
}

#[tauri::command]
pub fn self_test_plan() -> Option<SelfTestPlan> {
    let test = config()?;
    let mut samples = test
        .samples
        .as_ref()
        .and_then(|folder| std::fs::read_dir(folder).ok())
        .map(|entries| {
            entries
                .filter_map(|entry| entry.ok().map(|entry| entry.path()))
                .filter(|path| path.is_file())
                .map(|path| path.to_string_lossy().into_owned())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    samples.sort();
    Some(SelfTestPlan { samples })
}

/// Writes the interface's findings and quits.
#[tauri::command]
pub fn self_test_report(app: AppHandle, report: String) -> Result<(), String> {
    let Some(test) = config() else {
        return Err("Loavy was not started for a self-test.".into());
    };
    std::fs::write(&test.report, report).map_err(|error| error.to_string())?;
    app.exit(0);
    Ok(())
}
