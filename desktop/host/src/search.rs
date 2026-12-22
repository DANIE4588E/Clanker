//! Fast content search and globbing for the agent's file tools, on ripgrep's own libraries:
//! a parallel, .gitignore-aware walk and a searcher that skips binary files.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use grep_regex::RegexMatcherBuilder;
use grep_searcher::sinks::UTF8;
use grep_searcher::{BinaryDetection, SearcherBuilder};
use ignore::{WalkBuilder, WalkState};
use serde::{Deserialize, Serialize};

use crate::{ApiError, ApiResult};

const MAX_FILE_BYTES: u64 = 10 * 1024 * 1024;
const TREE_TIME: Duration = Duration::from_secs(2);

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
/// any folder, as the app's own list_files does. Several may be given, separated by commas; a name
/// that really holds the comma still matches too.
fn glob_matcher(pattern: &str) -> ApiResult<globset::GlobSet> {
    let mut set = globset::GlobSetBuilder::new();
    set.add(one_glob(pattern)?);
    let list = glob_list(pattern);
    if list.iter().any(|g| g != pattern.trim()) {
        for g in &list {
            set.add(one_glob(g)?);
        }
    }
    set.build().map_err(|e| ApiError::bad(format!("Invalid glob: {e}")))
}

/// The globs of a comma-separated list; commas inside braces and classes belong to their glob.
/// Empty when the braces don't pair up, which leaves the pattern to be read whole.
fn glob_list(pattern: &str) -> Vec<String> {
    let whole: Vec<char> = format!("{{{pattern}}}").chars().collect();
    match brace_at(&whole, 0) {
        Some((alts, next)) if next == whole.len() => alts.iter().map(|g| g.trim().to_string()).filter(|g| !g.is_empty()).collect(),
        _ => Vec::new(),
    }
}

fn one_glob(pattern: &str) -> ApiResult<globset::Glob> {
    let p = pattern.trim().replace('\\', "/");
    let p = p.trim_start_matches("./").to_string();
    // A brace part is a whole glob, so the parts are written out first: `{src/lib/**}` with `/*.ts`
    // after it has to read as the two in a row, or a file straight inside `src/lib` is missed.
    if p.matches('{').count() > 64 {
        return Err(ApiError::bad("Glob has too many brace groups (maximum 64)."));
    }
    let p = expand_braces(&p).unwrap_or(p);
    let full = if p.contains('/') { p } else { format!("**/{p}") };
    globset::GlobBuilder::new(&full)
        .case_insensitive(true)
        .literal_separator(true)
        .build()
        .map_err(|e| ApiError::bad(format!("Invalid glob: {e}")))
}

/// More brace groups than this are matched where they stand instead of being written out.
const MAX_COMBINATIONS: usize = 256;

/// `p` with every brace group replaced by one group of whole patterns, or None when there is
/// nothing to rewrite or the groups hold more paths than the cap.
fn expand_braces(p: &str) -> Option<String> {
    let parts = expand(p)?;
    if parts.len() < 2 {
        return None;
    }
    // A part still holding a brace is a literal one, which would not survive being joined up.
    if parts.iter().any(|part| part.contains('{') || part.contains('}')) {
        return None;
    }
    Some(format!("{{{}}}", parts.join(",")))
}

/// The cross product of `g`'s brace groups, each held together with the text around it.
fn expand(g: &str) -> Option<Vec<String>> {
    let chars: Vec<char> = g.chars().collect();
    let mut patterns = vec![String::new()];
    let mut i = 0;
    while i < chars.len() {
        if chars[i] != '{' {
            let mut end = i;
            while end < chars.len() && chars[end] != '{' {
                end += 1;
            }
            let text: String = chars[i..end].iter().collect();
            patterns.iter_mut().for_each(|part| part.push_str(&text));
            i = end;
            continue;
        }
        let Some((alts, next)) = brace_at(&chars, i) else {
            patterns.iter_mut().for_each(|part| part.push('{')); // never closed, so plain text
            i += 1;
            continue;
        };
        let mut opts: Vec<String> = Vec::new();
        for alt in alts {
            let inner = expand(&alt).unwrap_or_else(|| vec![alt.clone()]);
            opts.extend(inner);
            if opts.len() > MAX_COMBINATIONS {
                return None;
            }
        }
        let mut joined: Vec<String> = Vec::new();
        for part in &patterns {
            for opt in &opts {
                joined.push(format!("{part}{opt}"));
                if joined.len() > MAX_COMBINATIONS {
                    return None;
                }
            }
        }
        patterns = joined;
        i = next;
    }
    Some(patterns)
}

/// The `{...}` group at `i`: the parts between its top-level commas, and where the text after it
/// starts. None when the group is never closed.
fn brace_at(chars: &[char], i: usize) -> Option<(Vec<String>, usize)> {
    let mut alts: Vec<String> = Vec::new();
    let mut depth = 0usize;
    let mut start = i + 1;
    let mut j = i + 1;
    while j < chars.len() {
        let c = chars[j];
        if c == '[' {
            if let Some(end) = class_end(chars, j) {
                j = end; // a class holds its own commas and braces
            }
            j += 1;
            continue;
        }
        match c {
            '{' => depth += 1,
            '}' if depth == 0 => {
                alts.push(chars[start..j].iter().collect());
                return Some((alts, j + 1));
            }
            '}' => depth -= 1,
            ',' if depth == 0 => {
                alts.push(chars[start..j].iter().collect());
                start = j + 1;
            }
            _ => {}
        }
        j += 1;
    }
    None
}

/// Where the `[...]` class opened at `i` closes (at its `]`), or None when it never does. A `]`
/// first is a member of the class.
fn class_end(chars: &[char], i: usize) -> Option<usize> {
    let mut j = i + 1;
    if matches!(chars.get(j), Some('!') | Some('^')) {
        j += 1;
    }
    if chars.get(j) == Some(&']') {
        j += 1;
    }
    while j < chars.len() && chars[j] != ']' {
        j += 1;
    }
    if j < chars.len() {
        Some(j)
    } else {
        None
    }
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

// Folders of installed dependencies: listed, but not looked into.
const DEPENDENCIES: [&str; 4] = ["node_modules", "__pycache__", "venv", "site-packages"];

#[derive(Serialize)]
pub struct TreeEntry {
    pub path: String,
    pub folder: bool,
}

#[derive(Serialize)]
pub struct TreeResult {
    pub entries: Vec<TreeEntry>,
}

/// Files and folders under `root`, a level at a time, skipping ignored ones: a limit (or running out
/// of time) cuts off what is deepest, never a folder near the top, however many files are before it.
pub fn tree(root: &Path, req: &GlobRequest) -> ApiResult<TreeResult> {
    let limit = req.limit.clamp(1, 20_000);
    let started = Instant::now();
    let mut entries = Vec::new();
    'levels: for depth in 1..=32 {
        let before = entries.len();
        let mut walk = walker(root);
        walk.max_depth(Some(depth)).sort_by_file_name(|a, b| a.cmp(b)).filter_entry(|e| {
            e.depth() < 2 || !e.path().parent().and_then(Path::file_name).is_some_and(|n| DEPENDENCIES.iter().any(|d| n == *d))
        });
        for entry in walk.build() {
            // The top level is always listed whole (up to the limit).
            if entries.len() >= limit || (depth > 1 && started.elapsed() > TREE_TIME) {
                break 'levels;
            }
            let Ok(entry) = entry else { continue };
            if entry.depth() != depth {
                continue;
            }
            let folder = entry.file_type().is_some_and(|t| t.is_dir());
            entries.push(TreeEntry { path: relative(root, entry.path()), folder });
        }
        if entries.len() == before {
            break;
        }
    }
    Ok(TreeResult { entries })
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
    fn globs_with_classes_and_braced_folders_match() {
        let m = |p: &str| glob_matcher(p).unwrap();
        // A class of letters spelled either way, and its negation.
        assert!(m("**/[Tt][Oo][Dd][Oo]*.md").is_match("TODO.md"));
        assert!(m("**/[Tt][Oo][Dd][Oo]*.md").is_match("docs/todo.md"));
        assert!(!m("**/[Tt][Oo][Dd][Oo]*.md").is_match("notes.md"));
        assert!(m("src/[ab]pp.ts").is_match("src/app.ts"));
        assert!(m("src/[!_]*.ts").is_match("src/app.ts"));
        assert!(!m("src/[!_]*.ts").is_match("src/_tmp.ts"));
        // Brace parts that hold whole folders, with `**` walking inside them.
        let deep = m("{src/lib/**,src/components/**}/*.ts");
        assert!(deep.is_match("src/lib/schedules.ts"));
        assert!(deep.is_match("src/lib/tools/index.ts"));
        assert!(!deep.is_match("src/app/settings/agent.tsx"));
        assert!(m("{src/lib,src/components}/**/*.ts").is_match("src/lib/tools/index.ts"));
        // A part ending in `**` reaches the folder it names and every folder under it.
        let two = m("{src/lib/**,scripts}/*.ts");
        assert!(two.is_match("src/lib/a.ts"));
        assert!(two.is_match("src/lib/deep/b.ts"));
        assert!(two.is_match("scripts/c.ts"));
        assert!(!two.is_match("android/app.ts"));
        assert!(m("*.{docx,pdf}").is_match("docs/a/notes.PDF"));
        assert!(m("{a,{b,c}}/x.ts").is_match("c/x.ts"));
        // The pattern's own folders anchor it; a bare name matches in any folder.
        assert!(m("src/a.ts").is_match("src/a.ts"));
        assert!(!m("src/a.ts").is_match("app/src/a.ts"));
        assert!(m("a.ts").is_match("app/src/a.ts"));
        // A comma-separated list is each of its globs, and a name may still hold a comma.
        let list = m("src/lib/*.ts, *.{md,txt}");
        assert!(list.is_match("src/lib/a.ts"));
        assert!(list.is_match("docs/b.txt"));
        assert!(!list.is_match("app/src/lib/a.ts"));
        assert!(m("a,b.txt").is_match("docs/a,b.txt"));
        assert!(m("*.ts,").is_match("a.ts"));
    }

    #[test]
    fn tree_lists_upper_levels_before_the_limit_cuts() {
        let tmp = std::env::temp_dir().join(format!("clanker-tree-{}", crate::auth::random_hex(4)));
        std::fs::create_dir_all(tmp.join("a/node_modules/dep")).unwrap();
        std::fs::create_dir_all(tmp.join("z")).unwrap();
        for i in 0..20 {
            std::fs::write(tmp.join(format!("a/{i}.txt")), "").unwrap();
        }
        let list = |limit| tree(&tmp, &GlobRequest { path: String::new(), pattern: None, limit }).unwrap().entries.into_iter().map(|e| e.path).collect::<Vec<_>>();
        assert_eq!(list(2), ["a", "z"]);
        let all = list(100);
        assert!(all.contains(&"a/node_modules".to_string()));
        assert!(!all.contains(&"a/node_modules/dep".to_string()));
        std::fs::remove_dir_all(&tmp).unwrap();
    }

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
