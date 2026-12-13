//! Fast content search and globbing for the agent's file tools, on ripgrep's own libraries:
//! a parallel, .gitignore-aware walk and a searcher that skips binary files.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use grep_regex::RegexMatcherBuilder;
use grep_searcher::sinks::UTF8;
use grep_searcher::{BinaryDetection, SearcherBuilder};
use ignore::{WalkBuilder, WalkState};
use serde::{Deserialize, Serialize};

use crate::{ApiError, ApiResult};

const MAX_FILE_BYTES: u64 = 10 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchRequest {
    pub path: String,
    pub pattern: String,
    #[serde(default)]
    pub glob: Option<String>,
    #[serde(default)]
    pub ignore_case: bool,
    #[serde(default = "default_max")]
    pub max_results: usize,
}

fn default_max() -> usize {
    300
}

#[derive(Serialize, Clone)]
pub struct Match {
    pub path: String,
    pub line: u64,
    pub text: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub matches: Vec<Match>,
    pub total: usize,
    pub files: usize,
}

/// A glob over paths relative to the search folder: a pattern without `/` matches a file's name in
/// any folder, as the app's own list_files does.
fn glob_matcher(pattern: &str) -> ApiResult<globset::GlobMatcher> {
    let p = pattern.trim().replace('\\', "/");
    let p = p.trim_start_matches("./");
    let full = if p.contains('/') { p.to_string() } else { format!("**/{p}") };
    globset::GlobBuilder::new(&full)
        .case_insensitive(true)
        .literal_separator(true)
        .build()
        .map(|g| g.compile_matcher())
        .map_err(|e| ApiError::bad(format!("Invalid glob: {e}")))
}

fn relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/")
}

fn walker(root: &Path) -> WalkBuilder {
    let mut b = WalkBuilder::new(root);
    b.hidden(true).git_ignore(true).git_global(false).git_exclude(true).require_git(false).follow_links(false);
    b
}

pub fn search(root: &Path, req: &SearchRequest) -> ApiResult<SearchResult> {
    let matcher = RegexMatcherBuilder::new()
        .case_insensitive(req.ignore_case)
        .build(&req.pattern)
        .map_err(|e| ApiError::bad(format!("Invalid regular expression (Rust regex syntax: no lookaround or backreferences): {e}")))?;
    let only = req.glob.as_deref().filter(|g| !g.trim().is_empty()).map(glob_matcher).transpose()?;
    let max = req.max_results.clamp(1, 2000);
    let matches = Arc::new(Mutex::new(Vec::<Match>::new()));
    let total = Arc::new(AtomicUsize::new(0));
    let files = Arc::new(AtomicUsize::new(0));
    let root_buf = root.to_path_buf();

    walker(root).build_parallel().run(|| {
        let matcher = matcher.clone();
        let only = only.clone();
        let matches = matches.clone();
        let total = total.clone();
        let files = files.clone();
        let root = root_buf.clone();
        let mut searcher = SearcherBuilder::new().binary_detection(BinaryDetection::quit(0)).line_number(true).build();
        Box::new(move |entry| {
            let Ok(entry) = entry else { return WalkState::Continue };
            if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
                return WalkState::Continue;
            }
            if entry.metadata().map(|m| m.len() > MAX_FILE_BYTES).unwrap_or(true) {
                return WalkState::Continue;
            }
            let rel = relative(&root, entry.path());
            if let Some(g) = &only {
                if !g.is_match(&rel) {
                    return WalkState::Continue;
                }
            }
            files.fetch_add(1, Ordering::Relaxed);
            let _ = searcher.search_path(
                &matcher,
                entry.path(),
                UTF8(|line, text| {
                    let n = total.fetch_add(1, Ordering::Relaxed);
                    if n < max {
                        let trimmed: String = text.trim().chars().take(300).collect();
                        matches.lock().unwrap().push(Match { path: rel.clone(), line, text: trimmed });
                    }
                    Ok(true)
                }),
            );
            WalkState::Continue
        })
    });

    let mut matches = std::mem::take(&mut *matches.lock().unwrap());
    matches.sort_by(|a, b| a.path.cmp(&b.path).then(a.line.cmp(&b.line)));
    Ok(SearchResult { matches, total: total.load(Ordering::Relaxed), files: files.load(Ordering::Relaxed) })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobRequest {
    pub path: String,
    #[serde(default)]
    pub pattern: Option<String>,
    #[serde(default = "default_limit")]
    pub limit: usize,
}

fn default_limit() -> usize {
    1000
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobEntry {
    pub path: String,
    pub size: u64,
    pub mtime: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobResult {
    pub entries: Vec<GlobEntry>,
    pub truncated: bool,
}

/// Files under `root` matching the pattern (every file without one), skipping ignored ones.
pub fn glob(root: &Path, req: &GlobRequest) -> ApiResult<GlobResult> {
    let matcher = req.pattern.as_deref().filter(|p| !p.trim().is_empty()).map(glob_matcher).transpose()?;
    let limit = req.limit.clamp(1, 20_000);
    let mut entries = Vec::new();
    let mut truncated = false;
    for entry in walker(root).build() {
        let Ok(entry) = entry else { continue };
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let rel = relative(root, entry.path());
        if let Some(m) = &matcher {
            if !m.is_match(&rel) {
                continue;
            }
        }
        if entries.len() >= limit {
            truncated = true;
            break;
        }
        let meta = entry.metadata().ok();
        entries.push(GlobEntry {
            path: rel,
            size: meta.as_ref().map(|m| m.len()).unwrap_or(0),
            mtime: meta
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs_f64() * 1000.0)
                .unwrap_or(0.0),
        });
    }
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(GlobResult { entries, truncated })
}

pub fn root_of(path: PathBuf) -> ApiResult<PathBuf> {
    if !path.is_dir() {
        return Err(ApiError::not_found(format!("No such folder: {}", path.display())));
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_lines_and_respects_globs() {
        let tmp = std::env::temp_dir().join(format!("clanker-search-{}", crate::auth::random_hex(4)));
        std::fs::create_dir_all(tmp.join("src")).unwrap();
        std::fs::write(tmp.join("src/a.ts"), "one\nneedle here\nthree\n").unwrap();
        std::fs::write(tmp.join("b.md"), "Needle\n").unwrap();
        std::fs::write(tmp.join("bin.dat"), b"needle\0\x01").unwrap();
        let r = search(&tmp, &SearchRequest { path: String::new(), pattern: "needle".into(), glob: None, ignore_case: true, max_results: 10 }).unwrap();
        assert_eq!(r.total, 2, "binary file skipped");
        let r = search(&tmp, &SearchRequest { path: String::new(), pattern: "needle".into(), glob: Some("*.ts".into()), ignore_case: false, max_results: 10 }).unwrap();
        assert_eq!(r.matches.len(), 1);
        assert_eq!(r.matches[0].path, "src/a.ts");
        assert_eq!(r.matches[0].line, 2);
        let g = glob(&tmp, &GlobRequest { path: String::new(), pattern: Some("*.ts".into()), limit: 10 }).unwrap();
        assert_eq!(g.entries.len(), 1);
        std::fs::remove_dir_all(&tmp).unwrap();
    }
}
