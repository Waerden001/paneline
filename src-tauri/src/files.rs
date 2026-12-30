//! Things that need a shell on the host rather than tmux: reading a draft file, and installing
//! the `paneline` command. Each is one short-lived `ssh` (or `sh`, for the local host) whose
//! variable input travels on stdin, never inside the command line, so no path needs quoting.
use crate::error::{AppError, AppResult};
use crate::lang::{english, tr};
use crate::ssh;
use crate::types::ConnTarget;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncWriteExt as _;

const TIMEOUT: Duration = Duration::from_secs(20);
/// Largest text that can be forwarded (bytes).
pub const TEXT_MAX: usize = 400_000;

/// The `paneline` command agents run on a host (see the file for what it does).
pub const CLI_SCRIPT: &str = include_str!("../resources/paneline.sh");

/// Reads two lines (directory, path), then prints the file, one byte past the limit at most.
/// `~/` is the home directory; a relative path is relative to the directory.
const READ_SCRIPT: &str = concat!(
    "sh -c 'IFS= read -r d; IFS= read -r p; ",
    "case \"$p\" in \"~/\"*) p=\"$HOME/${p#??}\";; esac; ",
    "if [ -n \"$d\" ]; then cd -- \"$d\" 2>/dev/null || cd -- \"$HOME\"; fi; ",
    "[ -f \"$p\" ] || { echo \"no such file: $p\" >&2; exit 3; }; ",
    "exec head -c 400001 -- \"$p\"'",
);

/// Reads one line (directory; empty = ~/.local/bin), then the script; installs it atomically.
const INSTALL_SCRIPT: &str = concat!(
    "sh -c 'IFS= read -r d; [ -n \"$d\" ] || d=\"$HOME/.local/bin\"; ",
    "mkdir -p \"$d\" && cat > \"$d/paneline.tmp\" && chmod 755 \"$d/paneline.tmp\" ",
    "&& mv \"$d/paneline.tmp\" \"$d/paneline\" && echo PL_INSTALLED'",
);

const CHECK_SCRIPT: &str = concat!(
    "sh -c 'PATH=\"$HOME/.local/bin:$PATH\"; ",
    "command -v paneline >/dev/null 2>&1 && echo PL_CLI=yes || echo PL_CLI=no'",
);

async fn run(target: &ConnTarget, script: &str, input: &[u8]) -> AppResult<std::process::Output> {
    let mut cmd = ssh::build_command(target, &["-T"], script)?;
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn()?;
    let mut stdin = child.stdin.take();
    let work = async {
        if let Some(mut s) = stdin.take() {
            // A command that fails early closes its end; its error text is what matters then.
            let _ = s.write_all(input).await;
            let _ = s.shutdown().await;
        }
        child.wait_with_output().await
    };
    match tokio::time::timeout(TIMEOUT, work).await {
        Ok(r) => Ok(r?),
        Err(_) => Err(AppError::Ssh(format!(
            "timed out after {} s",
            TIMEOUT.as_secs()
        ))),
    }
}

fn failure(out: &std::process::Output) -> AppError {
    let e = String::from_utf8_lossy(&out.stderr).trim().to_string();
    AppError::Ssh(if e.is_empty() {
        format!("exited with {}", out.status)
    } else {
        e
    })
}

/// `what`: the thing's name in Chinese and English.
fn one_line(what: (&str, &str), s: &str) -> AppResult<()> {
    if s.chars().any(char::is_control) {
        return Err(AppError::Invalid(if english() {
            format!("the {} contains a control character", what.1)
        } else {
            format!("{}里有控制字符", what.0)
        }));
    }
    Ok(())
}

/// The text of a file on the host, for forwarding. `path` may be absolute, `~/…`, or relative
/// to `cwd` (an agent's working directory). Refuses files over `TEXT_MAX` and non-text files.
pub async fn read_text(target: &ConnTarget, cwd: &str, path: &str) -> AppResult<String> {
    let path = path.trim();
    if path.is_empty() {
        return Err(AppError::Invalid(
            tr("没有指定文件", "no file given").into(),
        ));
    }
    one_line(("目录", "directory"), cwd)?;
    one_line(("路径", "path"), path)?;
    let out = run(target, READ_SCRIPT, format!("{cwd}\n{path}\n").as_bytes()).await?;
    if !out.status.success() {
        return Err(failure(&out));
    }
    if out.stdout.len() > TEXT_MAX {
        let kb = TEXT_MAX / 1000;
        return Err(AppError::Invalid(if english() {
            format!("the file is too long to forward (over {kb} KB)")
        } else {
            format!("文件太长，无法转发（超过 {kb} KB）")
        }));
    }
    if out.stdout.contains(&0) {
        return Err(AppError::Invalid(
            tr("这不是文本文件", "this is not a text file").into(),
        ));
    }
    String::from_utf8(out.stdout).map_err(|_| {
        AppError::Invalid(tr("文件不是 UTF-8 文本", "the file is not UTF-8 text").into())
    })
}

/// Install (or update) the `paneline` command on a host, in `dir` (None = `~/.local/bin`).
pub async fn install_cli(target: &ConnTarget, dir: Option<&str>) -> AppResult<()> {
    let dir = dir.unwrap_or("");
    one_line(("目录", "directory"), dir)?;
    let mut input = format!("{dir}\n").into_bytes();
    input.extend_from_slice(CLI_SCRIPT.as_bytes());
    let out = run(target, INSTALL_SCRIPT, &input).await?;
    if !out.status.success() || !String::from_utf8_lossy(&out.stdout).contains("PL_INSTALLED") {
        return Err(failure(&out));
    }
    Ok(())
}

/// Whether agents on the host can run `paneline` (it is on PATH, counting `~/.local/bin`).
pub async fn cli_installed(target: &ConnTarget) -> AppResult<bool> {
    let out = run(target, CHECK_SCRIPT, b"").await?;
    if !out.status.success() {
        return Err(failure(&out));
    }
    Ok(String::from_utf8_lossy(&out.stdout).contains("PL_CLI=yes"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scripts_are_safe_for_any_login_shell() {
        // One line, wrapped in a single pair of single quotes, no `!` (csh history).
        for s in [READ_SCRIPT, INSTALL_SCRIPT, CHECK_SCRIPT] {
            assert!(s.starts_with("sh -c '") && s.ends_with('\''));
            assert_eq!(s.matches('\'').count(), 2, "{s}");
            assert!(!s.contains('\n') && !s.contains('!'));
        }
        assert!(CLI_SCRIPT.starts_with("#!/bin/sh\n"));
    }
}
