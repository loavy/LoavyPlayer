use std::{
    collections::hash_map::RandomState,
    hash::{BuildHasher, Hasher},
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
    process::Stdio,
    sync::atomic::{AtomicBool, AtomicU64, Ordering},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use anyhow::{bail, Context, Result};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, BufReader},
    process::Command,
};

use super::{
    atomic_replace, download_verified_asset, file_sha256, find_executable_on_path,
    hide_console_window, read_bounded, terminate_child, useful_error, DownloadFormat, DownloadMode,
    DownloadOptions, DownloadProgress, DownloadResult, DownloadSource, PinnedAsset, ProcessFailure,
    ToolHealth,
};

const YT_DLP_VERSION: &str = "2026.08.19";
const PREVIOUS_YT_DLP_VERSION: &str = "2026.07.04";
const DENO_VERSION: &str = "2.9.5";

// The builds Loavy installs, per system. Checksums come from each release's
// own SHA2-256SUMS / .sha256sum files (the Deno program's from its archive).
#[cfg(target_os = "windows")]
mod pinned {
    pub const YT_DLP_ASSET: &str = "yt-dlp.exe";
    pub const YT_DLP_SHA256: &str =
        "66674953fe251b89f4d08c5f0e35e0728679bd67ab3d7d05c0562af101dd3e7a";
    pub const PREVIOUS_YT_DLP_SHA256: &str =
        "52fe3c26dcf71fbdc85b528589020bb0b8e383155cfa81b64dd447bbe35e24b8e";
    pub const DENO_ARCHIVE: &str = "deno-x86_64-pc-windows-msvc.zip";
    pub const DENO_ZIP_SHA256: &str =
        "171efab55ac6b9881fd53ee4c20f8bf3bb1340ffc618483746909014db12216a";
    pub const DENO_EXECUTABLE: &str = "deno.exe";
    pub const DENO_EXECUTABLE_SHA256: &str =
        "98f8c2a2d470e4ccb04c935c86ff8050817d877762aec5eaee9e409ccb3b9fd";
}

#[cfg(not(target_os = "windows"))]
mod pinned {
    pub const YT_DLP_ASSET: &str = "yt-dlp_linux";
    pub const YT_DLP_SHA256: &str =
        "58162f9bfdc27458ea47bfcb311cf47028f17d8154a8bf7d689861d46399230a";
    pub const PREVIOUS_YT_DLP_SHA256: &str =
        "6bbb3d314cde4febe36e5fa1d55462e29c974f63444e707871834f6d8cc210ae";
    pub const DENO_ARCHIVE: &str = "deno-x86_64-unknown-linux-gnu.zip";
    pub const DENO_ZIP_SHA256: &str =
        "8b010a3b1a4a0188a67cdb8a7a27348b2a501af78aec7fc74f2ace167368d530";
    pub const DENO_EXECUTABLE: &str = "deno";
    pub const DENO_EXECUTABLE_SHA256: &str =
        "dc480c462c8c3582524f3e75c160613d0a975e1f66b5465995d58bae236da7d3";
}

use pinned::{
    DENO_ARCHIVE, DENO_EXECUTABLE, DENO_EXECUTABLE_SHA256, DENO_ZIP_SHA256, PREVIOUS_YT_DLP_SHA256,
    YT_DLP_ASSET, YT_DLP_SHA256,
};

fn yt_dlp_download_url(tag: &str) -> String {
    format!("https://github.com/yt-dlp/yt-dlp/releases/download/{tag}/{YT_DLP_ASSET}")
}

fn deno_download_url() -> String {
    format!("https://github.com/denoland/deno/releases/download/v{DENO_VERSION}/{DENO_ARCHIVE}")
}
const MAX_TOOL_BYTES: u64 = 128 * 1024 * 1024;
const MAX_DENO_ARCHIVE_BYTES: u64 = 96 * 1024 * 1024;
const MAX_DENO_EXECUTABLE_BYTES: u64 = 192 * 1024 * 1024;
const MAX_STDERR_BYTES: usize = 64 * 1024;
const PROGRESS_PREFIX: &str = "LOAVY_PROGRESS|";
const PHASE_PREFIX: &str = "LOAVY_PHASE|";
const STAGING_OUTPUT_TEMPLATE: &str = "%(autonumber)06d.%(ext)s";
const MAX_TARGET_COMPONENT_BYTES: usize = 120;
const MAX_TARGET_COMPONENTS: usize = 32;
const MAX_RENDERED_TARGET_BYTES: usize = 8 * 1024;
static NEXT_STAGING_ID: AtomicU64 = AtomicU64::new(0);

pub(super) struct DirectToolStatus {
    pub yt_dlp: ToolHealth,
    pub js_runtime: ToolHealth,
}

#[derive(Debug, Clone)]
pub(super) struct JsRuntime {
    pub name: &'static str,
    pub version: String,
    pub executable: PathBuf,
}

impl JsRuntime {
    pub fn yt_dlp_argument(&self) -> String {
        format!("{}:{}", self.name, self.executable.to_string_lossy())
    }
}

#[derive(Debug)]
pub(super) struct StagedFile {
    pub source: PathBuf,
    pub rendered_target: String,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum FinalizedFile {
    Moved(PathBuf),
    AlreadyExists(PathBuf),
}

#[derive(Debug)]
pub(super) struct StagingDirectory {
    pub path: PathBuf,
    canonical_destination: PathBuf,
    active: bool,
}

impl StagingDirectory {
    pub(super) async fn create(destination: &Path) -> Result<Self> {
        let canonical_destination = tokio::fs::canonicalize(destination)
            .await
            .context("Could not validate the download destination.")?;
        let timestamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();

        for attempt in 0..32_u64 {
            let sequence = NEXT_STAGING_ID.fetch_add(1, Ordering::Relaxed);
            let name = format!(
                ".loavy-direct-{}-{timestamp}-{}",
                std::process::id(),
                sequence.saturating_add(attempt)
            );
            let candidate = canonical_destination.join(name);
            match tokio::fs::create_dir(&candidate).await {
                Ok(()) => {
                    let canonical = match tokio::fs::canonicalize(&candidate).await {
                        Ok(canonical) => canonical,
                        Err(error) => {
                            let _ = tokio::fs::remove_dir_all(&candidate).await;
                            return Err(error)
                                .context("Could not validate the direct-download staging folder.");
                        }
                    };
                    if canonical.parent() != Some(canonical_destination.as_path()) {
                        let _ = tokio::fs::remove_dir_all(&candidate).await;
                        bail!("The direct-download staging folder escaped the destination.");
                    }
                    return Ok(Self {
                        path: canonical,
                        canonical_destination,
                        active: true,
                    });
                }
                Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
                Err(error) => {
                    return Err(error)
                        .context("Could not create the direct-download staging folder.")
                }
            }
        }

        bail!("Could not allocate a unique direct-download staging folder.")
    }

    pub(super) async fn cleanup(&mut self) -> Result<()> {
        if self.active {
            tokio::fs::remove_dir_all(&self.path)
                .await
                .context("Could not clean the direct-download staging folder.")?;
            self.active = false;
        }
        Ok(())
    }
}

impl Drop for StagingDirectory {
    fn drop(&mut self) {
        if self.active {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }
}

fn new_record_prefix() -> String {
    let mut hasher = RandomState::new().build_hasher();
    hasher.write_u128(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos(),
    );
    hasher.write_u32(std::process::id());
    hasher.write_u64(NEXT_STAGING_ID.fetch_add(1, Ordering::Relaxed));
    format!("LOAVY_FILE_{:016x}|", hasher.finish())
}

/// Parses `prefix + filepath|id|duration|thumbnail|rendered target`.
fn parse_file_record(line: &str, record_prefix: &str) -> Option<FileRecord> {
    let payload = line.strip_prefix(record_prefix)?;
    let mut fields = payload.splitn(5, '|');
    let source = fields.next()?.trim();
    let id = fields.next()?.trim();
    let duration = fields.next()?.trim();
    let thumbnail = fields.next()?.trim();
    let rendered_target = fields.next()?;
    if source.is_empty() {
        return None;
    }
    let known = |value: &str| !value.is_empty() && !value.eq_ignore_ascii_case("NA");
    Some(FileRecord {
        path: PathBuf::from(source),
        id: if known(id) {
            id.to_string()
        } else {
            String::new()
        },
        duration: duration.parse().ok(),
        thumbnail: known(thumbnail).then(|| thumbnail.to_string()),
        rendered_target: rendered_target.to_string(),
    })
}

pub(super) fn safe_relative_target(rendered: &str, format: DownloadFormat) -> Result<PathBuf> {
    if rendered.len() > MAX_RENDERED_TARGET_BYTES {
        bail!("The resolved filename is unexpectedly long.");
    }

    let raw_components = rendered.split('/').collect::<Vec<_>>();
    if raw_components.len() > MAX_TARGET_COMPONENTS {
        bail!("The resolved folder structure contains too many levels.");
    }

    let mut relative = PathBuf::new();
    let last_index = raw_components.len().saturating_sub(1);
    for (index, raw_component) in raw_components.into_iter().enumerate() {
        let extension_bytes = if index == last_index {
            format.as_str().len() + 1
        } else {
            0
        };
        let max_bytes = MAX_TARGET_COMPONENT_BYTES.saturating_sub(extension_bytes);
        let mut component = sanitize_target_component(raw_component, max_bytes);
        if index == last_index {
            component.push('.');
            component.push_str(format.as_str());
        }
        relative.push(component);
    }
    Ok(relative)
}

pub(super) fn sanitize_target_component(raw: &str, max_bytes: usize) -> String {
    let mut sanitized = raw
        .chars()
        .map(|character| {
            if character.is_control()
                || matches!(
                    character,
                    '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'
                )
            {
                '_'
            } else {
                character
            }
        })
        .collect::<String>();
    sanitized = sanitized
        .trim()
        .trim_end_matches('.')
        .trim_end()
        .to_string();
    if sanitized.is_empty() || matches!(sanitized.as_str(), "." | "..") {
        sanitized = "_".to_string();
    }
    if is_windows_reserved_name(&sanitized) {
        sanitized.insert(0, '_');
    }
    truncate_utf8_bytes(&mut sanitized, max_bytes);
    sanitized = sanitized
        .trim()
        .trim_end_matches('.')
        .trim_end()
        .to_string();
    if sanitized.is_empty() || matches!(sanitized.as_str(), "." | "..") {
        sanitized = "_".to_string();
    }
    if is_windows_reserved_name(&sanitized) {
        sanitized.insert(0, '_');
        truncate_utf8_bytes(&mut sanitized, max_bytes);
    }
    sanitized
}

fn truncate_utf8_bytes(value: &mut String, max_bytes: usize) {
    if value.len() <= max_bytes {
        return;
    }
    let boundary = value
        .char_indices()
        .map(|(index, _)| index)
        .take_while(|index| *index <= max_bytes)
        .last()
        .unwrap_or(0);
    value.truncate(boundary);
}

fn is_windows_reserved_name(component: &str) -> bool {
    let basename = component
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end_matches([' ', '.'])
        .to_ascii_uppercase();
    matches!(
        basename.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || basename
        .strip_prefix("COM")
        .or_else(|| basename.strip_prefix("LPT"))
        .is_some_and(|suffix| suffix.len() == 1 && matches!(suffix.as_bytes()[0], b'1'..=b'9'))
}

async fn create_safe_target_parent(
    canonical_destination: &Path,
    relative_parent: &Path,
) -> Result<PathBuf> {
    let mut current = canonical_destination.to_path_buf();
    for component in relative_parent.iter() {
        let candidate = current.join(component);
        match tokio::fs::create_dir(&candidate).await {
            Ok(()) => {}
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error).context("Could not create a download target folder."),
        }
        let canonical = tokio::fs::canonicalize(&candidate)
            .await
            .context("Could not validate a download target folder.")?;
        if !canonical.starts_with(canonical_destination) {
            bail!("A resolved download folder escaped the selected destination.");
        }
        if !tokio::fs::metadata(&canonical)
            .await
            .context("Could not inspect a download target folder.")?
            .is_dir()
        {
            bail!("A resolved download folder is not a directory.");
        }
        current = canonical;
    }
    Ok(current)
}

pub(super) async fn finalize_staged_file(
    staging: &StagingDirectory,
    staged_file: StagedFile,
    format: DownloadFormat,
) -> Result<FinalizedFile> {
    let canonical_source = tokio::fs::canonicalize(&staged_file.source)
        .await
        .context("Could not validate a staged audio file.")?;
    if canonical_source.parent() != Some(staging.path.as_path()) {
        bail!("A staged audio file escaped its isolated download folder.");
    }
    let source_metadata = tokio::fs::metadata(&canonical_source)
        .await
        .context("Could not inspect a staged audio file.")?;
    if !source_metadata.is_file() {
        bail!("A staged download was not a regular file.");
    }
    let source_extension = canonical_source
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default();
    if !source_extension.eq_ignore_ascii_case(format.as_str()) {
        bail!("A staged download had an unexpected audio extension.");
    }

    let relative_target = safe_relative_target(&staged_file.rendered_target, format)?;
    let filename = relative_target
        .file_name()
        .context("The resolved filename was empty.")?;
    let relative_parent = relative_target.parent().unwrap_or_else(|| Path::new(""));
    let canonical_parent =
        create_safe_target_parent(&staging.canonical_destination, relative_parent).await?;
    if !canonical_parent.starts_with(&staging.canonical_destination) {
        bail!("The resolved download target escaped the selected destination.");
    }
    let target = canonical_parent.join(filename);

    match tokio::fs::symlink_metadata(&target).await {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() || !metadata.is_file() {
                bail!("The resolved download target already exists but is not a regular file.");
            }
            let canonical_existing = tokio::fs::canonicalize(&target)
                .await
                .context("Could not validate an existing download target.")?;
            if !canonical_existing.starts_with(&staging.canonical_destination) {
                bail!("An existing download target escaped the selected destination.");
            }
            return Ok(FinalizedFile::AlreadyExists(target));
        }
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => return Err(error).context("Could not inspect the download target."),
    }

    tokio::fs::rename(&canonical_source, &target)
        .await
        .context("Could not move a staged audio file into the selected destination.")?;
    let canonical_target = tokio::fs::canonicalize(&target)
        .await
        .context("Could not validate the completed download target.")?;
    if !canonical_target.starts_with(&staging.canonical_destination) {
        bail!("A completed download escaped the selected destination.");
    }
    Ok(FinalizedFile::Moved(target))
}

pub(super) async fn status(app_data_dir: &Path) -> DirectToolStatus {
    let (yt_dlp, js_runtime) =
        tokio::join!(yt_dlp_health(app_data_dir), js_runtime_health(app_data_dir));
    DirectToolStatus { yt_dlp, js_runtime }
}

/// Everything needed to run yt-dlp, prepared once per download.
#[derive(Debug, Clone)]
pub(super) struct YtDlpTools {
    pub executable: PathBuf,
    pub ffmpeg: PathBuf,
    pub js_runtime: Option<JsRuntime>,
    pub cache_dir: PathBuf,
    pub cookies_from_browser: Option<String>,
}

pub(super) async fn prepare_tools<F>(
    app_data_dir: &Path,
    cancel: &AtomicBool,
    report_progress: &mut F,
    source: DownloadSource,
    require_js_runtime: bool,
    cookies_from_browser: Option<&str>,
) -> Result<YtDlpTools>
where
    F: FnMut(DownloadProgress),
{
    let executable =
        ensure_yt_dlp(app_data_dir, cancel, report_progress, UpdatePolicy::Auto).await?;
    let ffmpeg =
        super::spotify::ensure_audio_processor(app_data_dir, cancel, source, report_progress)
            .await?;
    let js_runtime = if require_js_runtime {
        Some(ensure_js_runtime(app_data_dir, cancel, report_progress, true).await?)
    } else {
        detect_js_runtime(app_data_dir).await
    };
    if cancel.load(Ordering::SeqCst) {
        bail!("Download cancelled.");
    }
    let cache_dir = app_data_dir.join("tools").join("yt-dlp-cache");
    tokio::fs::create_dir_all(&cache_dir)
        .await
        .context("Could not create the yt-dlp cache folder.")?;
    Ok(YtDlpTools {
        executable,
        ffmpeg,
        js_runtime,
        cache_dir,
        cookies_from_browser: cookies_from_browser.map(str::to_string),
    })
}

impl YtDlpTools {
    /// Shared arguments for every yt-dlp run (downloads and searches).
    fn base_command(&self, use_cookies: bool) -> Command {
        let mut command = Command::new(&self.executable);
        hide_console_window(&mut command);
        command
            .kill_on_drop(true)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            // yt-dlp is a Python program: without these, Windows pipes use the
            // ANSI code page and titles with accents arrive as invalid UTF-8.
            .env("PYTHONUTF8", "1")
            .env("PYTHONIOENCODING", "utf-8")
            .args(["--ignore-config", "--no-colors", "--encoding", "utf-8"])
            .arg("--cache-dir")
            .arg(&self.cache_dir);
        if let Some(runtime) = &self.js_runtime {
            command.arg("--js-runtimes").arg(runtime.yt_dlp_argument());
        }
        if use_cookies {
            if let Some(browser) = &self.cookies_from_browser {
                command.arg("--cookies-from-browser").arg(browser);
            }
        }
        command
    }
}

/// How yt-dlp should talk to YouTube for one attempt.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ClientStrategy {
    /// yt-dlp's own defaults (best in most cases).
    Default,
    /// Other YouTube player clients, slower requests and more retries. Used
    /// after a 403, a bot check, or a missing format.
    Alternate,
}

pub(super) struct YtDlpJob<'a> {
    pub url: &'a str,
    pub mode: DownloadMode,
    pub format: DownloadFormat,
    /// yt-dlp output template for the final name (rendered by yt-dlp).
    pub target_template: &'a str,
    pub strategy: ClientStrategy,
    pub use_cookies: bool,
    pub source: DownloadSource,
}

/// A converted file waiting in the staging folder, as reported by yt-dlp.
#[derive(Debug, Clone)]
pub(super) struct FileRecord {
    pub path: PathBuf,
    pub id: String,
    pub duration: Option<f64>,
    pub thumbnail: Option<String>,
    pub rendered_target: String,
}

pub(super) struct JobOutcome {
    pub success: bool,
    pub exit_code: Option<i32>,
    pub stderr: String,
    pub records: Vec<FileRecord>,
}

/// Runs one yt-dlp download into `staging`. Files stay in the staging folder;
/// the caller decides their final names and moves them.
pub(super) async fn run_job<F>(
    tools: &YtDlpTools,
    staging: &StagingDirectory,
    job: YtDlpJob<'_>,
    cancel: &AtomicBool,
    report_progress: &mut F,
) -> Result<JobOutcome>
where
    F: FnMut(DownloadProgress),
{
    let source_format = match job.format {
        DownloadFormat::M4a => "bestaudio[ext=m4a]/bestaudio/best",
        DownloadFormat::Mp3 | DownloadFormat::Opus | DownloadFormat::Flac => "bestaudio/best",
    };
    let record_prefix = new_record_prefix();
    let file_record_template = format!(
        "after_move:{record_prefix}%(filepath)s|%(id)s|%(duration)s|%(thumbnail)s|{}",
        job.target_template
    );
    let mut command = tools.base_command(job.use_cookies);
    command
        .current_dir(&staging.path)
        .args([
            "--newline",
            "--progress",
            "--progress-delta",
            "0.25",
            "--windows-filenames",
            "--trim-filenames",
            "180",
            "--continue",
            "--no-overwrites",
            "--retries",
            "10",
            "--fragment-retries",
            "10",
            "--file-access-retries",
            "5",
            "--retry-sleep",
            "http:exp=1:20",
            "--retry-sleep",
            "fragment:exp=1:20",
            "--socket-timeout",
            "30",
            "--format",
        ])
        .arg(source_format)
        .args([
            "--extract-audio",
            "--embed-metadata",
            "--audio-format",
            job.format.as_str(),
            "--audio-quality",
            "0",
            "--progress-template",
            "download:LOAVY_PROGRESS|%(progress.downloaded_bytes)s|%(progress.total_bytes,progress.total_bytes_estimate)s|%(progress._percent_str)s|%(info.playlist_index)s|%(info.n_entries)s|%(info.title)s",
            "--progress-template",
            "postprocess:LOAVY_PHASE|processing|%(info.playlist_index)s|%(info.n_entries)s|%(info.title)s",
            "--print",
            "before_dl:LOAVY_PHASE|reading|%(playlist_index)s|%(n_entries)s|%(title)s",
            "--print",
            "post_process:LOAVY_PHASE|embedding|%(playlist_index)s|%(n_entries)s|%(title)s",
            "--print",
        ])
        .arg(&file_record_template)
        .arg("--ffmpeg-location")
        .arg(&tools.ffmpeg)
        .args(["--output", STAGING_OUTPUT_TEMPLATE]);

    if job.strategy == ClientStrategy::Alternate {
        command.args([
            "--extractor-args",
            "youtube:player_client=tv,web_safari,mweb",
            "--extractor-retries",
            "5",
            "--sleep-requests",
            "1",
        ]);
    } else {
        command.args(["--extractor-retries", "3"]);
    }

    match job.mode {
        DownloadMode::Single => {
            command.arg("--no-playlist");
        }
        DownloadMode::Album | DownloadMode::Playlist => {
            command.args(["--yes-playlist", "--no-abort-on-error"]);
        }
    }
    command.arg(job.url);

    let mut child = command.spawn().context("Could not start yt-dlp.")?;
    let stdout = child
        .stdout
        .take()
        .context("Could not read yt-dlp output.")?;
    let mut stdout_reader = BufReader::new(stdout);
    let mut line_buffer = Vec::with_capacity(1024);
    let stderr = child
        .stderr
        .take()
        .context("Could not read yt-dlp errors.")?;
    let stderr_task = tokio::spawn(read_bounded(stderr, MAX_STDERR_BYTES));

    let mut records = Vec::new();
    loop {
        if cancel.load(Ordering::SeqCst) {
            terminate_child(&mut child).await;
            let _ = stderr_task.await;
            bail!("Download cancelled.");
        }

        tokio::select! {
            read = stdout_reader.read_until(b'\n', &mut line_buffer) => {
                let read = read.context("Could not read yt-dlp progress.")?;
                // Decode leniently: one odd byte must never abort a download.
                let line = (read > 0).then(|| {
                    String::from_utf8_lossy(&line_buffer)
                        .trim_end_matches(['\r', '\n'])
                        .to_string()
                });
                line_buffer.clear();
                match line {
                    Some(line) => {
                        if let Some(mut progress) = parse_progress_line(&line) {
                            progress.source = job.source;
                            report_progress(progress);
                        } else if let Some(mut progress) = parse_phase_line(&line) {
                            progress.source = job.source;
                            report_progress(progress);
                        } else if let Some(mut record) = parse_file_record(&line, &record_prefix) {
                            if !record.path.is_absolute() {
                                record.path = staging.path.join(&record.path);
                            }
                            records.push(record);
                        }
                    }
                    None => break,
                }
            }
            _ = tokio::time::sleep(Duration::from_millis(150)) => {}
        }
    }

    let status = loop {
        if cancel.load(Ordering::SeqCst) {
            terminate_child(&mut child).await;
            let _ = stderr_task.await;
            bail!("Download cancelled.");
        }
        tokio::select! {
            status = child.wait() => break status.context("Could not finish yt-dlp.")?,
            _ = tokio::time::sleep(Duration::from_millis(150)) => {}
        }
    };
    let stderr = stderr_task.await.unwrap_or_default();
    Ok(JobOutcome {
        success: status.success(),
        exit_code: status.code(),
        stderr,
        records,
    })
}

/// Why an attempt failed, as far as retrying is concerned.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum RetryReason {
    /// Temporary network problem: try the same thing again.
    Network,
    /// YouTube changed something: a newer yt-dlp or other clients may help.
    Stale,
    /// YouTube asked to confirm this isn't a bot.
    BotCheck,
    /// Reading browser cookies failed (locked or encrypted database).
    Cookies,
}

pub(super) fn retry_reason(stderr: &str) -> Option<RetryReason> {
    let lower = stderr.to_ascii_lowercase();
    let has = |markers: &[&str]| markers.iter().any(|marker| lower.contains(marker));
    if has(&[
        "cookie database",
        "cookies from",
        "failed to decrypt",
        "could not find firefox",
        "could not find chrome",
        "browser cookies",
    ]) {
        return Some(RetryReason::Cookies);
    }
    if has(&["not a bot", "confirm you're not", "confirm you’re not"]) {
        return Some(RetryReason::BotCheck);
    }
    if has(&[
        "http error 403",
        "403: forbidden",
        "requested format is not available",
        "unable to extract",
        "signature extraction failed",
        "n challenge",
        "challenge solving failed",
        "only images are available",
        "please update",
        "nsig extraction failed",
        "player response",
        "unsupported youtube response",
        "po token",
        "sabr",
    ]) {
        return Some(RetryReason::Stale);
    }
    if has(&[
        "timed out",
        "temporary failure",
        "connection reset",
        "connection aborted",
        "network is unreachable",
        "remote end closed",
        "http error 429",
        "http error 500",
        "http error 502",
        "http error 503",
        "http error 504",
        "incomplete read",
        "getaddrinfo failed",
    ]) {
        return Some(RetryReason::Network);
    }
    None
}

/// Adds artwork to a file that has none. YouTube videos use their (always
/// JPEG) thumbnails; other sites use the thumbnail yt-dlp reported.
async fn add_missing_cover(record: &FileRecord, client: Option<&reqwest::Client>) {
    let Some(client) = client else { return };
    let mut urls = super::tagging::youtube_thumbnail_urls(&record.id);
    if let Some(thumbnail) = &record.thumbnail {
        if thumbnail.starts_with("https://") {
            urls.push(super::tagging::upscale_music_artwork(thumbnail));
        }
    }
    if urls.is_empty() {
        return;
    }
    let Some(cover) = super::tagging::fetch_first_image(client, &urls).await else {
        return;
    };
    let tags = super::tagging::TrackTags {
        cover: Some(cover),
        ..Default::default()
    };
    let _ = super::tagging::write_tags_async(record.path.clone(), tags, false).await;
}

pub(super) async fn download<F>(
    url: reqwest::Url,
    destination: &Path,
    app_data_dir: &Path,
    options: DownloadOptions<'_>,
    cancel: &AtomicBool,
    report_progress: &mut F,
) -> Result<DownloadResult>
where
    F: FnMut(DownloadProgress),
{
    let DownloadOptions {
        mode,
        format,
        naming,
        cookies_from_browser,
    } = options;
    let youtube = is_youtube_url(&url);
    let mut tools = prepare_tools(
        app_data_dir,
        cancel,
        report_progress,
        DownloadSource::Web,
        youtube,
        cookies_from_browser,
    )
    .await?;
    let rendered_target_template = naming.yt_dlp_target(mode);
    let image_client = super::tagging::http_client();

    let mut strategy = ClientStrategy::Default;
    let mut use_cookies = youtube && tools.cookies_from_browser.is_some();
    let mut updated = false;
    let mut notes: Vec<String> = Vec::new();
    let mut attempt = 0_u32;
    loop {
        if cancel.load(Ordering::SeqCst) {
            bail!("Download cancelled.");
        }
        report_progress(DownloadProgress {
            phase: "reading".to_string(),
            percent: None,
            bytes_written: 0,
            total_bytes: None,
            title: if attempt > 0 {
                format!("Trying again (attempt {} of 4)", attempt + 1)
            } else {
                match mode {
                    DownloadMode::Single => "Reading song information".to_string(),
                    DownloadMode::Album => "Reading album information".to_string(),
                    DownloadMode::Playlist => "Reading playlist information".to_string(),
                }
            },
            item_index: None,
            item_count: None,
            source: DownloadSource::Web,
        });

        let mut staging = StagingDirectory::create(destination).await?;
        let outcome = match run_job(
            &tools,
            &staging,
            YtDlpJob {
                url: url.as_str(),
                mode,
                format,
                target_template: &rendered_target_template,
                strategy,
                use_cookies,
                source: DownloadSource::Web,
            },
            cancel,
            report_progress,
        )
        .await
        {
            Ok(outcome) => outcome,
            Err(error) => {
                let _ = staging.cleanup().await;
                return Err(error);
            }
        };

        let mut warnings = parse_yt_dlp_errors(&outcome.stderr);
        if !outcome.success && warnings.is_empty() && !outcome.records.is_empty() {
            warnings.push(useful_error(
                &outcome.stderr,
                "One or more playlist items could not be downloaded.",
            ));
        }

        let mut files = Vec::with_capacity(outcome.records.len());
        let mut skipped = 0_usize;
        for record in &outcome.records {
            if cancel.load(Ordering::SeqCst) {
                let _ = staging.cleanup().await;
                bail!("Download cancelled.");
            }
            report_progress(DownloadProgress {
                phase: "saving".to_string(),
                percent: None,
                bytes_written: 0,
                total_bytes: None,
                title: "Adding artwork and saving".to_string(),
                item_index: None,
                item_count: None,
                source: DownloadSource::Web,
            });
            add_missing_cover(record, image_client.as_ref()).await;
            let staged_file = StagedFile {
                source: record.path.clone(),
                rendered_target: record.rendered_target.clone(),
            };
            match finalize_staged_file(&staging, staged_file, format).await {
                Ok(FinalizedFile::Moved(path)) => files.push(path),
                Ok(FinalizedFile::AlreadyExists(path)) => {
                    skipped += 1;
                    files.push(path);
                }
                Err(error) => {
                    warnings.push(format!("Could not save a downloaded track: {error:#}"))
                }
            }
        }
        if let Err(error) = staging.cleanup().await {
            warnings.push(error.to_string());
        }

        files.sort();
        files.dedup();
        if !files.is_empty() {
            warnings.extend(notes);
            let files = files
                .into_iter()
                .map(|path| path.to_string_lossy().to_string())
                .collect::<Vec<_>>();
            let downloaded = files.len().saturating_sub(skipped);
            let failed = parse_yt_dlp_errors(&outcome.stderr).len();
            return Ok(DownloadResult {
                url: url.to_string(),
                destination: destination.to_string_lossy().to_string(),
                downloaded_count: downloaded,
                skipped_count: skipped,
                failed_count: failed,
                warnings,
                files,
                mode,
                source: DownloadSource::Web,
                format,
            });
        }

        // Nothing was saved. Decide whether another attempt can help.
        let reason = retry_reason(&outcome.stderr);
        let can_retry = attempt < 3
            && match reason {
                Some(RetryReason::Network) => true,
                Some(RetryReason::Cookies) => use_cookies,
                Some(RetryReason::Stale) => {
                    !updated || (youtube && strategy == ClientStrategy::Default)
                }
                Some(RetryReason::BotCheck) => youtube && strategy == ClientStrategy::Default,
                None => false,
            };
        if !can_retry {
            let summary = if outcome.success {
                warnings.first().cloned().unwrap_or_else(|| {
                    useful_error(&outcome.stderr, "yt-dlp did not produce an audio file.")
                })
            } else {
                useful_error(&outcome.stderr, "yt-dlp could not download this URL.")
            };
            return Err(ProcessFailure {
                summary,
                exit_code: outcome.exit_code,
                stderr: outcome.stderr,
            }
            .into());
        }

        match reason {
            Some(RetryReason::Network) => {
                tokio::time::sleep(Duration::from_secs(2 + u64::from(attempt) * 2)).await;
            }
            Some(RetryReason::Cookies) => {
                use_cookies = false;
                notes.push(
                    "Loavy couldn't read your browser's YouTube sign-in, so it downloaded without it. Close the browser or choose Firefox in YouTube sign-in."
                        .to_string(),
                );
            }
            Some(RetryReason::Stale) if !updated => {
                updated = true;
                if let Ok(executable) =
                    ensure_yt_dlp(app_data_dir, cancel, report_progress, UpdatePolicy::Force).await
                {
                    tools.executable = executable;
                }
            }
            _ => {
                strategy = ClientStrategy::Alternate;
            }
        }
        attempt += 1;
    }
}

/// Runs a yt-dlp search and returns flat results (no download).
pub(super) async fn search(
    tools: &YtDlpTools,
    query_url: &str,
    limit: usize,
    from_music: bool,
    cancel: &AtomicBool,
) -> Result<Vec<super::matcher::Candidate>> {
    // Searches never use browser cookies: a locked cookie database must not
    // stop Loavy from finding songs.
    let mut command = tools.base_command(false);
    command
        .args([
            "--flat-playlist",
            "--dump-single-json",
            "--no-warnings",
            "--extractor-retries",
            "3",
            "--socket-timeout",
            "20",
            "--playlist-end",
        ])
        .arg(limit.to_string())
        .arg(query_url);
    let child = command
        .spawn()
        .context("Could not start the YouTube search.")?;
    let output = tokio::select! {
        output = child.wait_with_output() => output.context("The YouTube search did not finish.")?,
        _ = async {
            loop {
                tokio::time::sleep(Duration::from_millis(150)).await;
                if cancel.load(Ordering::SeqCst) { break; }
            }
        } => bail!("Download cancelled."),
        _ = tokio::time::sleep(Duration::from_secs(60)) => bail!("The YouTube search timed out."),
    };
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        bail!("{}", useful_error(&stderr, "The YouTube search failed."));
    }
    let value: serde_json::Value = serde_json::from_slice(&output.stdout)
        .context("The YouTube search returned unreadable results.")?;
    Ok(parse_search_results(&value, from_music))
}

pub(super) fn parse_search_results(
    value: &serde_json::Value,
    from_music: bool,
) -> Vec<super::matcher::Candidate> {
    let entries = value
        .get("entries")
        .and_then(serde_json::Value::as_array)
        .cloned()
        .unwrap_or_default();
    entries
        .iter()
        .filter_map(|entry| {
            let id = entry
                .get("id")
                .and_then(serde_json::Value::as_str)?
                .to_string();
            // Only videos (11 character ids); skip channels, albums and playlists.
            if id.len() != 11 {
                return None;
            }
            if let Some(url) = entry.get("url").and_then(serde_json::Value::as_str) {
                if url.contains("/channel/") || url.contains("list=") && !url.contains("watch") {
                    return None;
                }
            }
            let title = entry
                .get("title")
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default()
                .to_string();
            let mut channel = ["channel", "uploader", "artist", "creator"]
                .iter()
                .find_map(|key| entry.get(*key).and_then(serde_json::Value::as_str))
                .unwrap_or_default()
                .to_string();
            if let Some(artists) = entry.get("artists").and_then(serde_json::Value::as_array) {
                let names = artists
                    .iter()
                    .filter_map(serde_json::Value::as_str)
                    .collect::<Vec<_>>()
                    .join(" ");
                if !names.is_empty() {
                    channel = format!("{channel} {names}");
                }
            }
            Some(super::matcher::Candidate {
                id,
                title,
                channel,
                duration_secs: entry.get("duration").and_then(serde_json::Value::as_f64),
                from_music,
                rank: 0,
            })
        })
        .enumerate()
        .map(|(rank, mut candidate)| {
            candidate.rank = rank;
            candidate
        })
        .collect()
}

/// Reads the browser's cookies through yt-dlp into a temporary cookie file and
/// returns its contents. The file is deleted right away.
pub(super) async fn export_browser_cookies(app_data_dir: &Path, browser: &str) -> Result<String> {
    let cancel = AtomicBool::new(false);
    let mut ignore_progress = |_progress: DownloadProgress| {};
    let executable =
        ensure_yt_dlp(app_data_dir, &cancel, &mut ignore_progress, UpdatePolicy::Auto).await?;
    let tools_dir = app_data_dir.join("tools");
    let cache_dir = tools_dir.join("yt-dlp-cache");
    tokio::fs::create_dir_all(&cache_dir)
        .await
        .context("Could not create the yt-dlp cache folder.")?;
    let tools = YtDlpTools {
        executable,
        ffmpeg: PathBuf::new(),
        js_runtime: None,
        cache_dir,
        cookies_from_browser: Some(browser.to_string()),
    };
    let jar = tools_dir.join(format!(
        "session-{}-{}.txt",
        std::process::id(),
        NEXT_STAGING_ID.fetch_add(1, Ordering::Relaxed)
    ));
    let mut command = tools.base_command(true);
    command
        .args([
            "--flat-playlist",
            "--skip-download",
            "--playlist-end",
            "1",
            "--no-warnings",
            "--socket-timeout",
            "20",
            "--cookies",
        ])
        .arg(&jar)
        .arg("https://music.youtube.com/playlist?list=LM");
    let child = command.spawn().context("Could not start yt-dlp.")?;
    let output = tokio::time::timeout(Duration::from_secs(90), child.wait_with_output()).await;
    let contents = tokio::fs::read_to_string(&jar).await;
    let _ = tokio::fs::remove_file(&jar).await;
    let output = output
        .context("Reading the browser sign-in took too long.")?
        .context("Could not finish yt-dlp.")?;
    match contents {
        Ok(text) if text.contains("youtube.com") => Ok(text),
        _ => {
            let stderr = String::from_utf8_lossy(&output.stderr);
            bail!(
                "{}",
                useful_error(&stderr, "Could not read the YouTube sign-in from this browser.")
            )
        }
    }
}

const STREAM_TOOLS_LIFETIME: Duration = Duration::from_secs(30 * 60);

type PreparedTools = Option<(std::time::Instant, YtDlpTools)>;

fn stream_tools_slot() -> &'static std::sync::Mutex<PreparedTools> {
    static SLOT: std::sync::OnceLock<std::sync::Mutex<PreparedTools>> = std::sync::OnceLock::new();
    SLOT.get_or_init(|| std::sync::Mutex::new(None))
}

fn cached_stream_tools(cookies_from_browser: Option<&str>) -> Option<YtDlpTools> {
    let slot = stream_tools_slot()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let (prepared_at, tools) = slot.as_ref()?;
    let usable = prepared_at.elapsed() < STREAM_TOOLS_LIFETIME
        && tools.cookies_from_browser.as_deref() == cookies_from_browser
        && tools.executable.is_file();
    let tools = usable.then(|| tools.clone());
    tools
}

fn remember_stream_tools(tools: &YtDlpTools) {
    *stream_tools_slot()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) =
        Some((std::time::Instant::now(), tools.clone()));
}

/// Saves one YouTube Music song's audio, as YouTube serves it (no
/// conversion), into `cache_dir` so Loavy can play it right away.
pub(super) async fn fetch_stream_audio(
    app_data_dir: &Path,
    video_id: &str,
    cache_dir: &Path,
    cookies_from_browser: Option<&str>,
) -> Result<PathBuf> {
    let cancel = AtomicBool::new(false);
    let mut ignore_progress = |_progress: DownloadProgress| {};
    // Preparing the tools checks for updates and can take seconds, so the
    // result is kept for a while: songs played one after another start sooner.
    let mut tools = match cached_stream_tools(cookies_from_browser) {
        Some(tools) => tools,
        None => {
            let tools = prepare_tools(
                app_data_dir,
                &cancel,
                &mut ignore_progress,
                DownloadSource::Web,
                true,
                cookies_from_browser,
            )
            .await?;
            remember_stream_tools(&tools);
            tools
        }
    };
    let url = format!("https://music.youtube.com/watch?v={video_id}");
    let mut strategy = ClientStrategy::Default;
    let mut use_cookies = false;
    let mut updated = false;
    let mut attempt = 0u8;
    loop {
        let (path, stderr, exit_code) =
            run_stream_job(&tools, &url, video_id, cache_dir, strategy, use_cookies).await?;
        if let Some(path) = path {
            return Ok(path);
        }
        let reason = retry_reason(&stderr);
        let can_retry = attempt < 3
            && match reason {
                Some(RetryReason::Network) => true,
                Some(RetryReason::Cookies) => use_cookies,
                Some(RetryReason::Stale) => !updated || strategy == ClientStrategy::Default,
                Some(RetryReason::BotCheck) => {
                    strategy == ClientStrategy::Default
                        || (!use_cookies && tools.cookies_from_browser.is_some())
                }
                None => strategy == ClientStrategy::Default,
            };
        if !can_retry {
            return Err(ProcessFailure {
                summary: useful_error(&stderr, "YouTube Music did not send this song."),
                exit_code,
                stderr,
            }
            .into());
        }
        match reason {
            Some(RetryReason::Network) => {
                tokio::time::sleep(Duration::from_secs(1 + u64::from(attempt))).await;
            }
            Some(RetryReason::Cookies) => use_cookies = false,
            Some(RetryReason::Stale) if !updated => {
                updated = true;
                if let Ok(executable) = ensure_yt_dlp(
                    app_data_dir,
                    &cancel,
                    &mut ignore_progress,
                    UpdatePolicy::Force,
                )
                .await
                {
                    tools.executable = executable;
                    remember_stream_tools(&tools);
                }
            }
            Some(RetryReason::BotCheck) if strategy != ClientStrategy::Default => {
                use_cookies = true;
            }
            _ => strategy = ClientStrategy::Alternate,
        }
        attempt += 1;
    }
}

async fn run_stream_job(
    tools: &YtDlpTools,
    url: &str,
    video_id: &str,
    cache_dir: &Path,
    strategy: ClientStrategy,
    use_cookies: bool,
) -> Result<(Option<PathBuf>, String, Option<i32>)> {
    const MARKER: &str = "LOAVY_STREAM|";
    let mut command = tools.base_command(use_cookies);
    command
        .args([
            "--no-playlist",
            "--no-simulate",
            "--no-mtime",
            "--retries",
            "5",
            "--fragment-retries",
            "5",
            "--socket-timeout",
            "20",
            "--format",
            "bestaudio[acodec=opus]/bestaudio[ext=m4a]/bestaudio/best",
            "--print",
            "after_move:LOAVY_STREAM|%(filepath)s",
            "--paths",
        ])
        .arg(cache_dir)
        .arg("--output")
        .arg(format!("{video_id}.%(ext)s"))
        .arg("--ffmpeg-location")
        .arg(&tools.ffmpeg);
    if strategy == ClientStrategy::Alternate {
        command.args([
            "--extractor-args",
            "youtube:player_client=tv,web_safari,mweb",
            "--extractor-retries",
            "5",
        ]);
    } else {
        command.args(["--extractor-retries", "3"]);
    }
    command.arg(url);
    let child = command.spawn().context("Could not start yt-dlp.")?;
    let output = tokio::time::timeout(Duration::from_secs(150), child.wait_with_output())
        .await
        .context("YouTube Music took too long to send this song.")?
        .context("Could not finish yt-dlp.")?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    let path = stdout
        .lines()
        .filter_map(|line| line.trim().strip_prefix(MARKER))
        .map(|path| {
            let path = PathBuf::from(path.trim());
            if path.is_absolute() {
                path
            } else {
                cache_dir.join(path)
            }
        })
        .find(|path| path.is_file());
    Ok((path, stderr, output.status.code()))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum UpdatePolicy {
    /// Check GitHub for a newer yt-dlp at most every few hours.
    Auto,
    /// Check now (after YouTube errors, or when repairing tools).
    Force,
}

/// How often Loavy looks for a new yt-dlp. YouTube changes often, and old
/// builds are the most common reason YouTube downloads stop working.
const YT_DLP_UPDATE_INTERVAL_SECS: u64 = 6 * 60 * 60;
const YT_DLP_LATEST_SUMS_URL: &str =
    "https://github.com/yt-dlp/yt-dlp/releases/latest/download/SHA2-256SUMS";

#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
struct YtDlpTrust {
    version: String,
    sha256: String,
    checked_at: u64,
}

fn yt_dlp_trust_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("tools").join("yt-dlp.trust.json")
}

async fn read_yt_dlp_trust(app_data_dir: &Path) -> Option<YtDlpTrust> {
    let content = tokio::fs::read(yt_dlp_trust_path(app_data_dir))
        .await
        .ok()?;
    serde_json::from_slice(&content).ok()
}

async fn write_yt_dlp_trust(app_data_dir: &Path, trust: &YtDlpTrust) {
    if let Ok(content) = serde_json::to_vec_pretty(trust) {
        let path = yt_dlp_trust_path(app_data_dir);
        let partial = path.with_extension("json.download");
        if tokio::fs::write(&partial, content).await.is_ok() {
            let _ = atomic_replace(&partial, &path).await;
        }
    }
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

/// Finds the newest stable yt-dlp release and the SHA-256 that the release
/// itself publishes for this system's yt-dlp build.
async fn latest_yt_dlp_release() -> Result<(String, String)> {
    let no_redirects = reqwest::Client::builder()
        .user_agent(concat!("Loavy-Player/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .context("Could not prepare the yt-dlp update check.")?;
    let response = no_redirects
        .get(YT_DLP_LATEST_SUMS_URL)
        .send()
        .await
        .context("Could not check for a newer yt-dlp.")?;
    let location = response
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|value| value.to_str().ok())
        .context("GitHub didn't say which yt-dlp release is the latest.")?
        .to_string();
    let tag =
        parse_release_tag(&location).context("GitHub returned an unexpected yt-dlp release.")?;
    let sums_url = format!("https://github.com/yt-dlp/yt-dlp/releases/download/{tag}/SHA2-256SUMS");

    let client = reqwest::Client::builder()
        .user_agent(concat!("Loavy-Player/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(30))
        .build()
        .context("Could not prepare the yt-dlp update check.")?;
    let sums = client
        .get(&sums_url)
        .send()
        .await
        .context("Could not download the yt-dlp checksums.")?
        .error_for_status()
        .context("GitHub rejected the yt-dlp checksum download.")?
        .text()
        .await
        .context("Could not read the yt-dlp checksums.")?;
    let sha = parse_sha256_sums(&sums, YT_DLP_ASSET)
        .context("The yt-dlp release has no checksum for this system.")?;
    Ok((tag, sha))
}

fn parse_release_tag(location: &str) -> Option<String> {
    let marker = "/releases/download/";
    let start = location.find(marker)? + marker.len();
    let tag = location[start..].split('/').next()?;
    (!tag.is_empty() && tag.len() <= 32 && tag.chars().all(|c| c.is_ascii_digit() || c == '.'))
        .then(|| tag.to_string())
}

fn parse_sha256_sums(sums: &str, file_name: &str) -> Option<String> {
    sums.lines().find_map(|line| {
        let mut parts = line.split_whitespace();
        let hash = parts.next()?;
        let name = parts.next()?.trim_start_matches('*');
        (name == file_name && hash.len() == 64 && hash.chars().all(|c| c.is_ascii_hexdigit()))
            .then(|| hash.to_ascii_lowercase())
    })
}

pub(super) async fn ensure_yt_dlp<F>(
    app_data_dir: &Path,
    cancel: &AtomicBool,
    report_progress: &mut F,
    policy: UpdatePolicy,
) -> Result<PathBuf>
where
    F: FnMut(DownloadProgress),
{
    if !super::MANAGED_TOOLS {
        let executable = super::system_tool("yt-dlp")?;
        tool_version(&executable)
            .await
            .context("The system yt-dlp could not start. Reinstall it and restart Loavy.")?;
        return Ok(executable);
    }
    let executable = yt_dlp_path(app_data_dir);
    let trust = read_yt_dlp_trust(app_data_dir).await;
    let current = trusted_yt_dlp_build(&executable, trust.as_ref()).await;
    let now = unix_now();
    let recently_checked = trust
        .as_ref()
        .is_some_and(|trust| now.saturating_sub(trust.checked_at) < YT_DLP_UPDATE_INTERVAL_SECS);
    if current.is_some() && policy == UpdatePolicy::Auto && recently_checked {
        return Ok(executable);
    }

    match latest_yt_dlp_release().await {
        Ok((tag, sha)) => {
            let current_hash = file_sha256(&executable).await.ok();
            if let (Some(version), Some(hash)) = (&current, &current_hash) {
                if hash.eq_ignore_ascii_case(&sha) {
                    write_yt_dlp_trust(
                        app_data_dir,
                        &YtDlpTrust {
                            version: version.clone(),
                            sha256: sha,
                            checked_at: now,
                        },
                    )
                    .await;
                    return Ok(executable);
                }
            }
            let url = yt_dlp_download_url(&tag);
            match install_yt_dlp(&executable, &url, &sha, &tag, cancel, report_progress).await {
                Ok(()) => {
                    write_yt_dlp_trust(
                        app_data_dir,
                        &YtDlpTrust {
                            version: tag,
                            sha256: sha,
                            checked_at: now,
                        },
                    )
                    .await;
                    return Ok(executable);
                }
                Err(error) if cancel.load(Ordering::SeqCst) => return Err(error),
                Err(_) if current.is_some() => {
                    remember_check(app_data_dir, &executable, current.as_deref(), now).await;
                    return Ok(executable);
                }
                Err(_) => {}
            }
        }
        Err(_) if current.is_some() => {
            remember_check(app_data_dir, &executable, current.as_deref(), now).await;
            return Ok(executable);
        }
        Err(_) => {}
    }

    // Offline or GitHub unavailable: fall back to the build pinned in Loavy.
    install_yt_dlp(
        &executable,
        &yt_dlp_download_url(YT_DLP_VERSION),
        YT_DLP_SHA256,
        YT_DLP_VERSION,
        cancel,
        report_progress,
    )
    .await?;
    remember_check(app_data_dir, &executable, Some(YT_DLP_VERSION), now).await;
    Ok(executable)
}

/// Records that the installed build was checked, so a failed update check
/// doesn't slow down every download.
async fn remember_check(app_data_dir: &Path, executable: &Path, version: Option<&str>, now: u64) {
    let (Some(version), Ok(hash)) = (version, file_sha256(executable).await) else {
        return;
    };
    write_yt_dlp_trust(
        app_data_dir,
        &YtDlpTrust {
            version: version.to_string(),
            sha256: hash,
            checked_at: now,
        },
    )
    .await;
}

async fn install_yt_dlp<F>(
    executable: &Path,
    url: &str,
    sha256: &str,
    expected_version: &str,
    cancel: &AtomicBool,
    report_progress: &mut F,
) -> Result<()>
where
    F: FnMut(DownloadProgress),
{
    let partial = executable.with_extension("download");
    let result = async {
        download_verified_asset(
            PinnedAsset {
                url,
                sha256,
                max_bytes: MAX_TOOL_BYTES,
                partial: &partial,
                title: "Updating yt-dlp",
                source: DownloadSource::Web,
            },
            cancel,
            report_progress,
        )
        .await?;
        validate_windows_executable(&partial, "yt-dlp").await?;
        if tool_version(&partial).await.as_deref() != Some(expected_version) {
            bail!("The downloaded yt-dlp executable did not start with the expected version.");
        }
        atomic_replace(&partial, executable)
            .await
            .context("Could not atomically install yt-dlp.")?;
        Ok(())
    }
    .await;
    if result.is_err() {
        let _ = tokio::fs::remove_file(&partial).await;
    }
    result
}

async fn trusted_yt_dlp_build(executable: &Path, trust: Option<&YtDlpTrust>) -> Option<String> {
    // Hash first: never launch an executable from the managed tools directory
    // until it matches a release that Loavy explicitly trusts (pinned in the
    // app, or verified against the release's own SHA2-256SUMS on install).
    let hash = file_sha256(executable).await.ok()?;
    let expected_version = if hash.eq_ignore_ascii_case(YT_DLP_SHA256) {
        YT_DLP_VERSION.to_string()
    } else if hash.eq_ignore_ascii_case(PREVIOUS_YT_DLP_SHA256) {
        PREVIOUS_YT_DLP_VERSION.to_string()
    } else if let Some(trust) = trust.filter(|trust| hash.eq_ignore_ascii_case(&trust.sha256)) {
        trust.version.clone()
    } else {
        return None;
    };
    let version = tool_version(executable).await?;
    (version == expected_version).then_some(version)
}

async fn yt_dlp_health(app_data_dir: &Path) -> ToolHealth {
    if !super::MANAGED_TOOLS {
        let version = match super::system_tool("yt-dlp") {
            Ok(path) => tool_version(&path).await,
            Err(_) => None,
        };
        return super::system_tool_health("yt-dlp", version);
    }
    let executable = yt_dlp_path(app_data_dir);
    if !executable.is_file() {
        return ToolHealth::missing(Some(YT_DLP_VERSION));
    }
    let trust = read_yt_dlp_trust(app_data_dir).await;
    match trusted_yt_dlp_build(&executable, trust.as_ref()).await {
        // Dates compare correctly as text (YYYY.MM.DD).
        Some(version) if version.as_str() >= YT_DLP_VERSION => {
            ToolHealth::ready(Some(version.clone()), Some(version.as_str()))
        }
        Some(version) => ToolHealth::update_available(version, YT_DLP_VERSION),
        None => ToolHealth::corrupt(
            None,
            Some(YT_DLP_VERSION),
            "The executable version or checksum is not a trusted Loavy build.",
        ),
    }
}

pub(super) async fn repair_tools<F>(
    app_data_dir: &Path,
    cancel: &AtomicBool,
    report_progress: &mut F,
) -> Result<()>
where
    F: FnMut(DownloadProgress),
{
    ensure_yt_dlp(app_data_dir, cancel, report_progress, UpdatePolicy::Force).await?;
    ensure_managed_deno(app_data_dir, cancel, report_progress).await?;
    Ok(())
}

pub(super) async fn ensure_js_runtime<F>(
    app_data_dir: &Path,
    cancel: &AtomicBool,
    report_progress: &mut F,
    allow_external: bool,
) -> Result<JsRuntime>
where
    F: FnMut(DownloadProgress),
{
    if allow_external {
        if let Some(runtime) = detect_js_runtime(app_data_dir).await {
            return Ok(runtime);
        }
    } else if let Some(runtime) = managed_deno_runtime(app_data_dir).await {
        return Ok(runtime);
    }
    ensure_managed_deno(app_data_dir, cancel, report_progress).await
}

async fn ensure_managed_deno<F>(
    app_data_dir: &Path,
    cancel: &AtomicBool,
    report_progress: &mut F,
) -> Result<JsRuntime>
where
    F: FnMut(DownloadProgress),
{
    if !super::MANAGED_TOOLS {
        return detect_js_runtime(app_data_dir)
            .await
            .context("Install Node.js 22+ or Deno 2.3+ on PATH, then restart Loavy.");
    }
    if let Some(runtime) = managed_deno_runtime(app_data_dir).await {
        return Ok(runtime);
    }

    let executable = deno_path(app_data_dir);
    let archive = executable.with_extension("zip.download");
    let partial = executable.with_extension("download");
    let deno_url = deno_download_url();
    let result = async {
        download_verified_asset(
            PinnedAsset {
                url: &deno_url,
                sha256: DENO_ZIP_SHA256,
                max_bytes: MAX_DENO_ARCHIVE_BYTES,
                partial: &archive,
                title: "Preparing the JavaScript runtime",
                source: DownloadSource::Web,
            },
            cancel,
            report_progress,
        )
        .await?;

        let archive_for_task = archive.clone();
        let partial_for_task = partial.clone();
        tokio::task::spawn_blocking(move || {
            extract_deno_executable(&archive_for_task, &partial_for_task)
        })
        .await
        .context("The JavaScript runtime extraction task did not finish.")??;
        validate_windows_executable(&partial, "JavaScript runtime").await?;
        let executable_hash = file_sha256(&partial).await?;
        if !executable_hash.eq_ignore_ascii_case(DENO_EXECUTABLE_SHA256) {
            bail!("The extracted JavaScript runtime checksum did not match the trusted release.");
        }
        let version = deno_version(&partial)
            .await
            .context("The downloaded JavaScript runtime did not start correctly.")?;
        if version != DENO_VERSION {
            bail!("The downloaded JavaScript runtime version could not be verified.");
        }
        atomic_replace(&partial, &executable)
            .await
            .context("Could not atomically install the JavaScript runtime.")?;
        Ok(JsRuntime {
            name: "deno",
            version,
            executable,
        })
    }
    .await;
    let _ = tokio::fs::remove_file(&archive).await;
    if result.is_err() {
        let _ = tokio::fs::remove_file(&partial).await;
    }
    result
}

fn extract_deno_executable(archive: &Path, destination: &Path) -> Result<()> {
    let file =
        std::fs::File::open(archive).context("Could not open the JavaScript runtime archive.")?;
    let mut archive = zip::ZipArchive::new(file)
        .context("The JavaScript runtime archive is not a valid ZIP file.")?;
    let matching_entries = (0..archive.len())
        .filter_map(|index| {
            archive
                .by_index_raw(index)
                .ok()
                .map(|entry| entry.name().replace('\\', "/"))
        })
        .filter(|name| name == DENO_EXECUTABLE)
        .count();
    if matching_entries != 1 {
        bail!("The JavaScript runtime archive did not contain exactly one Deno program.");
    }
    let mut entry = archive
        .by_name(DENO_EXECUTABLE)
        .context("The JavaScript runtime executable was missing from its archive.")?;
    if entry.is_dir() || entry.size() == 0 || entry.size() > MAX_DENO_EXECUTABLE_BYTES {
        bail!("The JavaScript runtime archive contained an invalid executable.");
    }
    if entry.enclosed_name().as_deref() != Some(Path::new(DENO_EXECUTABLE)) {
        bail!("The JavaScript runtime archive contained an unsafe path.");
    }
    let mut output = std::fs::File::create(destination)
        .context("Could not create the JavaScript runtime executable.")?;
    let copied = std::io::copy(
        &mut entry.by_ref().take(MAX_DENO_EXECUTABLE_BYTES + 1),
        &mut output,
    )
    .context("Could not extract the JavaScript runtime executable.")?;
    if copied == 0 || copied > MAX_DENO_EXECUTABLE_BYTES {
        bail!("The extracted JavaScript runtime was unexpectedly large.");
    }
    output
        .flush()
        .context("Could not finish extracting the JavaScript runtime.")?;
    output
        .sync_all()
        .context("Could not commit the JavaScript runtime to disk.")?;
    Ok(())
}

async fn managed_deno_runtime(app_data_dir: &Path) -> Option<JsRuntime> {
    if !super::MANAGED_TOOLS {
        return None;
    }
    let executable = deno_path(app_data_dir);
    if !file_sha256(&executable)
        .await
        .is_ok_and(|hash| hash.eq_ignore_ascii_case(DENO_EXECUTABLE_SHA256))
    {
        return None;
    }
    let version = deno_version(&executable).await?;
    (version == DENO_VERSION).then_some(JsRuntime {
        name: "deno",
        version,
        executable,
    })
}

pub(super) async fn detect_js_runtime(app_data_dir: &Path) -> Option<JsRuntime> {
    if let Some(runtime) = managed_deno_runtime(app_data_dir).await {
        return Some(runtime);
    }
    if let Some(executable) = find_executable_on_path(&["deno.exe", "deno"]) {
        if let Some(version) = deno_version(&executable).await {
            if version_at_least(&version, 2, 3) {
                return Some(JsRuntime {
                    name: "deno",
                    version,
                    executable,
                });
            }
        }
    }
    if let Some(executable) = find_executable_on_path(&["node.exe", "node"]) {
        if let Some(version) = node_version(&executable).await {
            if version_at_least(&version, 22, 0) {
                return Some(JsRuntime {
                    name: "node",
                    version,
                    executable,
                });
            }
        }
    }
    None
}

async fn js_runtime_health(app_data_dir: &Path) -> ToolHealth {
    if let Some(runtime) = detect_js_runtime(app_data_dir).await {
        return ToolHealth::ready(
            Some(runtime.version),
            super::MANAGED_TOOLS.then_some(DENO_VERSION),
        )
        .with_provider(runtime.name);
    }
    if !super::MANAGED_TOOLS {
        return super::system_tool_health("Node.js 22+ or Deno 2.3+", None);
    }
    if deno_path(app_data_dir).is_file() {
        ToolHealth::corrupt(
            None,
            Some(DENO_VERSION),
            "The managed Deno executable failed its checksum or version verification.",
        )
        .with_provider("deno")
    } else {
        ToolHealth::missing(Some(DENO_VERSION)).with_provider("deno")
    }
}

async fn deno_version(executable: &Path) -> Option<String> {
    command_version(executable, &["--version"])
        .await?
        .lines()
        .next()?
        .trim()
        .strip_prefix("deno ")
        .map(str::to_string)
}

async fn node_version(executable: &Path) -> Option<String> {
    command_version(executable, &["--version"])
        .await?
        .lines()
        .next()?
        .trim()
        .strip_prefix('v')
        .map(str::to_string)
}

async fn command_version(executable: &Path, arguments: &[&str]) -> Option<String> {
    if !executable.is_file() {
        return None;
    }
    let mut command = Command::new(executable);
    command.kill_on_drop(true).stdin(Stdio::null());
    hide_console_window(&mut command);
    tokio::time::timeout(Duration::from_secs(8), command.args(arguments).output())
        .await
        .ok()
        .and_then(Result::ok)
        .filter(|output| output.status.success())
        .and_then(|output| String::from_utf8(output.stdout).ok())
        .filter(|version| !version.trim().is_empty())
}

fn version_at_least(version: &str, minimum_major: u64, minimum_minor: u64) -> bool {
    let mut parts = version
        .split('.')
        .filter_map(|part| part.parse::<u64>().ok());
    let major = parts.next().unwrap_or(0);
    let minor = parts.next().unwrap_or(0);
    (major, minor) >= (minimum_major, minimum_minor)
}

fn is_youtube_url(url: &reqwest::Url) -> bool {
    url.host_str().is_some_and(|host| {
        let host = host.trim_start_matches("www.").to_ascii_lowercase();
        host == "youtube.com" || host.ends_with(".youtube.com") || host == "youtu.be"
    })
}

async fn tool_version(executable: &Path) -> Option<String> {
    command_version(executable, &["--version"])
        .await
        .map(|version| version.trim().to_string())
        .filter(|version| !version.is_empty())
}

async fn validate_windows_executable(path: &Path, title: &str) -> Result<()> {
    super::prepare_downloaded_executable(path, title).await
}

fn yt_dlp_path(app_data_dir: &Path) -> PathBuf {
    let name = if cfg!(target_os = "windows") {
        "yt-dlp.exe"
    } else {
        "yt-dlp"
    };
    app_data_dir.join("tools").join(name)
}

fn deno_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir
        .join("tools")
        .join("deno")
        .join(DENO_EXECUTABLE)
}

fn parse_progress_line(line: &str) -> Option<DownloadProgress> {
    let payload = line.strip_prefix(PROGRESS_PREFIX)?;
    let fields = payload.splitn(6, '|').collect::<Vec<_>>();
    if fields.len() != 6 {
        return None;
    }

    Some(DownloadProgress {
        phase: "downloading".to_string(),
        percent: parse_percent(fields[2]),
        bytes_written: parse_u64(fields[0]).unwrap_or(0),
        total_bytes: parse_u64(fields[1]),
        title: unavailable_to_default(fields[5], "Downloading"),
        item_index: parse_u64(fields[3]),
        item_count: parse_u64(fields[4]),
        source: DownloadSource::Web,
    })
}

fn parse_phase_line(line: &str) -> Option<DownloadProgress> {
    let payload = line.strip_prefix(PHASE_PREFIX)?;
    let fields = payload.splitn(4, '|').collect::<Vec<_>>();
    if fields.len() != 4 {
        return None;
    }
    let phase = match fields[0].trim() {
        "reading" => "reading",
        "processing" => "processing",
        "embedding" => "embedding",
        "saving" => "saving",
        _ => return None,
    };
    Some(DownloadProgress {
        phase: phase.to_string(),
        percent: None,
        bytes_written: 0,
        total_bytes: None,
        title: unavailable_to_default(fields[3], "Processing audio"),
        item_index: parse_u64(fields[1]),
        item_count: parse_u64(fields[2]),
        source: DownloadSource::Web,
    })
}

fn parse_u64(value: &str) -> Option<u64> {
    let value = value.trim();
    if value.is_empty() || value.eq_ignore_ascii_case("NA") || value.eq_ignore_ascii_case("none") {
        None
    } else {
        value.parse().ok()
    }
}

fn parse_percent(value: &str) -> Option<f64> {
    value.trim().trim_end_matches('%').trim().parse().ok()
}

fn unavailable_to_default(value: &str, default: &str) -> String {
    let value = value.trim();
    if value.is_empty() || value.eq_ignore_ascii_case("NA") {
        default.to_string()
    } else {
        value.to_string()
    }
}

fn parse_yt_dlp_errors(stderr: &str) -> Vec<String> {
    let mut errors = stderr
        .lines()
        .filter_map(|line| {
            line.find("ERROR:")
                .map(|index| line[index..].trim().to_string())
        })
        .take(20)
        .collect::<Vec<_>>();
    errors.sort();
    errors.dedup();
    errors
}

#[cfg(test)]
mod tests {
    use std::{io::Write as _, path::PathBuf, time::SystemTime};

    use super::{
        extract_deno_executable, finalize_staged_file, is_youtube_url, parse_file_record,
        parse_phase_line, parse_progress_line, parse_release_tag, parse_search_results,
        parse_sha256_sums, parse_yt_dlp_errors, retry_reason, safe_relative_target,
        sanitize_target_component, version_at_least, DownloadFormat, FinalizedFile, RetryReason,
        StagedFile, StagingDirectory, MAX_TARGET_COMPONENT_BYTES,
    };

    fn temporary_test_directory(label: &str) -> PathBuf {
        let unique = SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "loavy-downloader-{label}-{}-{unique}",
            std::process::id()
        ));
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn parses_yt_dlp_progress() {
        let progress =
            parse_progress_line("LOAVY_PROGRESS|524288|1048576| 50.0%|2|12|Example song")
                .expect("progress");

        assert_eq!(progress.bytes_written, 524_288);
        assert_eq!(progress.total_bytes, Some(1_048_576));
        assert_eq!(progress.percent, Some(50.0));
        assert_eq!(progress.item_index, Some(2));
        assert_eq!(progress.item_count, Some(12));
        assert_eq!(progress.title, "Example song");
    }

    #[test]
    fn parses_indeterminate_postprocessing_phases() {
        let processing =
            parse_phase_line("LOAVY_PHASE|processing|2|12|Example song").expect("phase");
        assert_eq!(processing.phase, "processing");
        assert_eq!(processing.percent, None);
        assert_eq!(processing.item_index, Some(2));
        assert_eq!(processing.item_count, Some(12));

        assert!(parse_phase_line("LOAVY_PHASE|unknown|2|12|Example song").is_none());
    }

    #[test]
    fn recognizes_youtube_hosts_and_runtime_version_floors() {
        for url in [
            "https://youtube.com/watch?v=example",
            "https://music.youtube.com/watch?v=example",
            "https://youtu.be/example",
        ] {
            assert!(is_youtube_url(&reqwest::Url::parse(url).unwrap()));
        }
        assert!(!is_youtube_url(
            &reqwest::Url::parse("https://notyoutube.com/watch?v=example").unwrap()
        ));
        assert!(version_at_least("2.9.5", 2, 3));
        assert!(!version_at_least("2.2.9", 2, 3));
        assert!(version_at_least("22.0.0", 22, 0));
        assert!(!version_at_least("21.9.0", 22, 0));
    }

    #[test]
    fn deno_archive_extraction_accepts_only_the_exact_safe_entry() {
        let root = temporary_test_directory("deno-zip");
        let valid_archive = root.join("valid.zip");
        let valid_output = root.join(super::DENO_EXECUTABLE);
        {
            let file = std::fs::File::create(&valid_archive).unwrap();
            let mut zip = zip::ZipWriter::new(file);
            zip.start_file(super::DENO_EXECUTABLE, zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(b"MZtest executable").unwrap();
            zip.finish().unwrap();
        }
        extract_deno_executable(&valid_archive, &valid_output).unwrap();
        assert_eq!(std::fs::read(&valid_output).unwrap(), b"MZtest executable");

        let unsafe_archive = root.join("unsafe.zip");
        let unsafe_output = root.join("unsafe.exe");
        {
            let file = std::fs::File::create(&unsafe_archive).unwrap();
            let mut zip = zip::ZipWriter::new(file);
            zip.start_file(format!("../{}", super::DENO_EXECUTABLE), zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(b"MZunsafe").unwrap();
            zip.finish().unwrap();
        }
        assert!(extract_deno_executable(&unsafe_archive, &unsafe_output).is_err());
        assert!(!unsafe_output.exists());

        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn reads_the_latest_release_and_its_windows_checksum() {
        assert_eq!(
            parse_release_tag(
                "https://github.com/yt-dlp/yt-dlp/releases/download/2026.11.20/SHA2-256SUMS"
            )
            .as_deref(),
            Some("2026.11.20")
        );
        assert!(
            parse_release_tag("https://github.com/yt-dlp/yt-dlp/releases/download/../x").is_none()
        );
        let sums = format!(
            "{}  yt-dlp\n{}  yt-dlp.exe\n",
            "a".repeat(64),
            "B".repeat(64)
        );
        assert_eq!(parse_sha256_sums(&sums, "yt-dlp.exe"), Some("b".repeat(64)));
        assert_eq!(parse_sha256_sums(&sums, "yt-dlp_x86.exe"), None);
    }

    #[test]
    fn picks_retry_reasons_from_yt_dlp_errors() {
        assert_eq!(
            retry_reason("ERROR: [youtube] x: Sign in to confirm you're not a bot"),
            Some(RetryReason::BotCheck)
        );
        assert_eq!(
            retry_reason("ERROR: unable to download video data: HTTP Error 403: Forbidden"),
            Some(RetryReason::Stale)
        );
        assert_eq!(
            retry_reason("ERROR: Read timed out."),
            Some(RetryReason::Network)
        );
        assert_eq!(
            retry_reason("ERROR: Could not copy Chrome cookie database"),
            Some(RetryReason::Cookies)
        );
        assert_eq!(retry_reason("ERROR: Video unavailable"), None);
    }

    #[test]
    fn reads_flat_search_results() {
        let value = serde_json::json!({"entries": [
            {"id": "dQw4w9WgXcQ", "title": "Song", "channel": "Artist - Topic", "duration": 213.0},
            {"id": "UCabcdefghijklmnopqrstuv", "title": "Artist", "url": "https://www.youtube.com/channel/UCabc"},
            {"id": "abcdefghijk", "title": "Song (Live)", "uploader": "Fan"}
        ]});
        let results = parse_search_results(&value, true);
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].duration_secs, Some(213.0));
        assert!(results[0].from_music);
        assert_eq!(results[1].rank, 1);
        assert_eq!(results[1].channel, "Fan");
    }

    #[test]
    fn extracts_unique_playlist_errors() {
        let errors = parse_yt_dlp_errors(
            "WARNING: unavailable\nERROR: [site] first item\nERROR: [site] first item\n",
        );
        assert_eq!(errors, vec!["ERROR: [site] first item"]);
    }

    #[test]
    fn parses_authenticated_file_records_without_trimming_the_target() {
        let prefix = "LOAVY_FILE_unpredictable|";
        let parsed = parse_file_record(
            "LOAVY_FILE_unpredictable|000001.m4a|dQw4w9WgXcQ|212.0|NA|  Artist / Song | x ",
            prefix,
        )
        .unwrap();
        assert_eq!(parsed.path, PathBuf::from("000001.m4a"));
        assert_eq!(parsed.id, "dQw4w9WgXcQ");
        assert_eq!(parsed.duration, Some(212.0));
        assert_eq!(parsed.thumbnail, None);
        assert_eq!(parsed.rendered_target, "  Artist / Song | x ");
        assert!(parse_file_record("LOAVY_FILE_spoof|000001.m4a|a|1|NA|Song", prefix).is_none());
    }

    #[test]
    fn makes_adversarial_rendered_targets_relative_and_safe() {
        let cases = [
            ("../escape", PathBuf::from("_").join("escape.m4a")),
            ("/rooted", PathBuf::from("_").join("rooted.m4a")),
            ("..\\escape", PathBuf::from(".._escape.m4a")),
            ("C:/escape", PathBuf::from("C_").join("escape.m4a")),
            ("\\\\server\\share", PathBuf::from("__server_share.m4a")),
            ("../../..", PathBuf::from("_").join("_").join("_.m4a")),
            ("", PathBuf::from("_.m4a")),
        ];

        for (rendered, expected) in cases {
            let actual = safe_relative_target(rendered, DownloadFormat::M4a).unwrap();
            assert_eq!(actual, expected, "unexpected target for {rendered:?}");
            assert!(!actual.is_absolute());
        }
    }

    #[test]
    fn sanitizes_windows_invalid_and_reserved_components() {
        assert_eq!(
            safe_relative_target("CON/aux.txt/Lpt9", DownloadFormat::Flac).unwrap(),
            PathBuf::from("_CON").join("_aux.txt").join("_Lpt9.flac")
        );
        assert_eq!(
            safe_relative_target("bad<name>|with?stars*", DownloadFormat::Opus).unwrap(),
            PathBuf::from("bad_name__with_stars_.opus")
        );
        let long = "é".repeat(MAX_TARGET_COMPONENT_BYTES);
        let sanitized = sanitize_target_component(&long, MAX_TARGET_COMPONENT_BYTES);
        assert!(sanitized.len() <= MAX_TARGET_COMPONENT_BYTES);
        assert!(sanitized.is_char_boundary(sanitized.len()));
    }

    #[tokio::test]
    async fn moves_a_staged_file_into_sanitized_custom_folders() {
        let root = temporary_test_directory("move");
        let mut staging = StagingDirectory::create(&root).await.unwrap();
        let source = staging.path.join("000001.m4a");
        tokio::fs::write(&source, b"new audio").await.unwrap();

        let result = finalize_staged_file(
            &staging,
            StagedFile {
                source,
                rendered_target: "Artist/Album/Song".to_string(),
            },
            DownloadFormat::M4a,
        )
        .await
        .unwrap();
        let FinalizedFile::Moved(target) = result else {
            panic!("expected a moved file");
        };
        assert_eq!(tokio::fs::read(&target).await.unwrap(), b"new audio");
        assert!(tokio::fs::canonicalize(&target)
            .await
            .unwrap()
            .starts_with(tokio::fs::canonicalize(&root).await.unwrap()));

        staging.cleanup().await.unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn a_collision_is_not_overwritten_or_reported_as_moved() {
        let root = temporary_test_directory("collision");
        let existing_parent = root.join("Artist");
        tokio::fs::create_dir(&existing_parent).await.unwrap();
        let existing = existing_parent.join("Song.m4a");
        tokio::fs::write(&existing, b"existing audio")
            .await
            .unwrap();

        let mut staging = StagingDirectory::create(&root).await.unwrap();
        let source = staging.path.join("000001.m4a");
        tokio::fs::write(&source, b"new audio").await.unwrap();
        let result = finalize_staged_file(
            &staging,
            StagedFile {
                source,
                rendered_target: "Artist/Song".to_string(),
            },
            DownloadFormat::M4a,
        )
        .await
        .unwrap();

        assert!(matches!(result, FinalizedFile::AlreadyExists(_)));
        assert_eq!(tokio::fs::read(&existing).await.unwrap(), b"existing audio");
        staging.cleanup().await.unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }
}
