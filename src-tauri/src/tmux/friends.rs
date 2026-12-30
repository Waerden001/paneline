//! Stable addresses for contacts. Never route an input by display name or by the
//! session's currently selected pane. A different incarnation needs a new binding.
use super::{client::Session, guard, protocol, sessions};
use crate::{
    error::{AppError, AppResult},
    types::ConnTarget,
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Peer {
    pub identity: String,
    pub session_id: String,
    pub session: String,
    pub pane_id: String,
    pub command: String,
    pub directory: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub screen: String,
    pub problem: Option<String>,
    pub token: String,
}

const ID: &str = "#{host}|#{socket_path}|#{pid}|#{start_time}|#{session_id}|#{session_created}|#{window_id}|#{pane_id}|#{pane_pid}";
fn format_row() -> String {
    [
        ID,
        "#{session_id}",
        "#{session_name}",
        "#{pane_id}",
        "#{pane_current_command}",
        "#{pane_in_mode}",
        "#{synchronize-panes}",
        "#{bracket_paste_flag}",
        "#{pane_dead}",
        "#{destroy-unattached}",
        "#{pane_current_path}",
    ]
    .join(protocol::SEP)
}

#[derive(Debug)]
struct Row {
    peer: Peer,
    paused: bool,
    bracketed: bool,
    volatile: bool,
}

fn off(v: &str) -> bool {
    matches!(v, "0" | "off")
}
fn parse(line: &str) -> Option<Row> {
    let f: Vec<_> = line.splitn(11, protocol::SEP).collect();
    if f.len() != 11 || !protocol::is_pane_id(f[3]) || !valid_id(f[1]) || f[0].is_empty() {
        return None;
    }
    Some(Row {
        peer: Peer {
            identity: f[0].into(),
            session_id: f[1].into(),
            session: f[2].into(),
            pane_id: f[3].into(),
            command: f[4].into(),
            directory: f[10].into(),
        },
        paused: !off(f[5]) || !off(f[6]) || !off(f[8]),
        // tmux 3.2a implements paste-buffer -p but does not expose bracket_paste_flag.
        // For an unknown flag keep -p negotiation only for a known agent foreground.
        bracketed: f[7] == "1" || f[7] == "on" || (f[7].is_empty() && guard::is_agent(f[4])),
        volatile: !off(f[9]),
    })
}
fn valid_id(id: &str) -> bool {
    id.strip_prefix('$')
        .is_some_and(|s| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit()))
}
fn invalid(s: &str) -> AppError {
    AppError::Invalid(s.into())
}
pub const STALE: &str = "好友的目标已变化或已结束，请重新绑定";

pub fn validate(peer: &Peer) -> AppResult<()> {
    if !valid_id(&peer.session_id)
        || !protocol::is_pane_id(&peer.pane_id)
        || peer.identity.chars().any(char::is_control)
        || peer.identity.len() > 2048
    {
        return Err(invalid(STALE));
    }
    Ok(())
}

async fn run(target: &ConnTarget, script: &str) -> AppResult<Vec<u8>> {
    let out = sessions::run(target, script).await?;
    if !out.status.success() {
        return Err(AppError::Tmux(sessions::stderr_text(&out)));
    }
    Ok(out.stdout)
}

pub async fn discover(target: &ConnTarget) -> AppResult<Vec<Peer>> {
    let out = sessions::run(
        target,
        &format!("tmux -u list-panes -a -F \"{}\"", format_row()),
    )
    .await?;
    if !out.status.success() {
        let msg = sessions::stderr_text(&out);
        if msg.contains("no server running")
            || (msg.contains("error connecting") && msg.contains("No such file"))
        {
            return Ok(vec![]);
        }
        return Err(AppError::Tmux(msg));
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let rows: Vec<_> = text.lines().filter_map(parse).map(|row| row.peer).collect();
    if rows.is_empty() && !text.trim().is_empty() {
        return Err(invalid("无法读取 tmux 会话列表"));
    }
    Ok(rows)
}

/// Only numeric tmux IDs reach the command line. Re-check before every reconnect,
/// including destroy-unattached (a background detach could otherwise close a session).
pub fn attach(peer: &Peer) -> String {
    protocol::remote_tmux(&format!(
        "tmux -u list-panes -s -t \"\\{}\" -F \"{}\" | grep -F -x -q -e {} || {{ echo \"{}\" >&2; exit 96; }}; \
         case $(tmux -u display-message -p -t {} \"#{{destroy-unattached}}\") in 0|off) ;; *) echo \"该会话设置为断开即销毁，已停止附着\" >&2; exit 96;; esac; \
         exec tmux -u -C attach-session -E -t \"\\{}\"",
        peer.session_id,
        ID,
        guard::literal(&peer.identity),
        STALE,
        peer.pane_id,
        peer.session_id
    ))
}

fn path_expr(path: &str) -> AppResult<String> {
    if path.is_empty() || path.len() > 4096 || path.chars().any(char::is_control) {
        return Err(invalid("请填写有效路径"));
    }
    if path == "~" {
        return Ok("\"$HOME\"".into());
    }
    if let Some(rest) = path.strip_prefix("~/") {
        return Ok(format!("\"$HOME/\"{}", guard::literal(rest)));
    }
    if !path.starts_with('/') {
        return Err(invalid("请使用绝对路径或 ~/ 开头的路径"));
    }
    Ok(guard::literal(path))
}

pub async fn create(target: &ConnTarget, name: &str, dir: &str, program: &str) -> AppResult<Peer> {
    if !protocol::is_valid_session(name) || name.contains('.') {
        return Err(invalid("会话名仅允许字母、数字、下划线和连字符"));
    }
    if !matches!(program, "claude" | "codex" | "shell") {
        return Err(invalid("未知启动程序"));
    }
    let directory = path_expr(dir)?;
    let (check, args) = if program == "shell" {
        (String::new(), String::new())
    } else {
        (
            format!(
                "exe=$(command -v {program}) && test -x \"$exe\" || {{ echo \"找不到 {program}，请检查 PATH\" >&2; exit 1; }}; "
            ),
            // Multiple arguments avoid a second shell expansion of the executable path.
            " /bin/sh -c \"exec \\\"\\$1\\\"\" sh \"$exe\"".to_string(),
        )
    };
    let cmd = format!(
        "cd {directory} || exit 1; {check}tmux -u new-session -d -P -F \"{}\" -s {name} -c \"$PWD\"{args}",
        format_row()
    );
    let data = run(target, &cmd).await?;
    let text = String::from_utf8_lossy(&data);
    text.lines()
        .filter_map(parse)
        .find(|r| r.peer.session == name)
        .map(|r| {
            let mut peer = r.peer;
            peer.directory = dir.to_string();
            if program != "shell" {
                peer.command = program.to_string();
            }
            peer
        })
        .ok_or_else(|| invalid("未拿到新会话信息，请先刷新已有会话"))
}

/// Files are read once into the local editor. Never upload paths as commands to a pane.
pub async fn read_draft(target: &ConnTarget, path: &str) -> AppResult<String> {
    let path = path_expr(path)?;
    let script = format!(
        "file={path}; test -f \"$file\" && test -r \"$file\" || {{ echo \"请检查文件路径和读取权限\" >&2; exit 1; }}; printf \"PL_DRAFT_BEGIN\\n\"; head -c {} < \"$file\"",
        guard::MAX_BYTES + 1
    );
    let data = run(target, &script).await?;
    let data = data
        .strip_prefix(b"PL_DRAFT_BEGIN\n")
        .ok_or_else(|| invalid("文件前出现额外输出，已取消导入"))?;
    let text = std::str::from_utf8(data)
        .map_err(|_| invalid("只支持 UTF-8 文本文件"))?
        .trim_start_matches('\u{feff}')
        .replace("\r\n", "\n");
    guard::validate_text(&text).map_err(invalid)?;
    Ok(text)
}

async fn inspect(s: &Session, peer: &Peer) -> AppResult<Row> {
    let rs = s
        .exec(format!(
            "list-panes -s -F {}",
            protocol::quote(&format_row())
        ))
        .await?;
    let row = rs[0]
        .text()
        .lines()
        .filter_map(parse)
        .find(|r| {
            r.peer.identity == peer.identity
                && r.peer.pane_id == peer.pane_id
                && r.peer.session_id == peer.session_id
        })
        .ok_or_else(|| invalid(STALE))?;
    if row.paused || row.volatile {
        return Err(invalid(
            "目标已暂停、启用了同步输入或断开即销毁，已拒绝发送",
        ));
    }
    Ok(row)
}
pub(super) async fn verify(s: &Session, peer: &Peer, pane: &str, paste: bool) -> AppResult<()> {
    if peer.pane_id != pane {
        return Err(invalid(STALE));
    }
    let row = inspect(s, peer).await?;
    if !row.bracketed && paste {
        return Err(invalid("目标不支持安全粘贴"));
    }
    Ok(())
}

pub(super) async fn check_composer(
    s: &Session,
    peer: &Peer,
    pane: &str,
    paste: bool,
) -> AppResult<()> {
    if peer.pane_id != pane {
        return Err(invalid(STALE));
    }
    let row = inspect(s, peer).await?;
    if guard::is_agent(&peer.command) && !guard::is_agent(&row.peer.command) {
        return Err(invalid("原 Agent 已离开前台，已阻止写入。请先检查终端"));
    }
    if guard::is_agent(&row.peer.command) && guard::needs_review(&screen(s, pane).await?) {
        return Err(invalid("可能正在等待确认，请先查看终端并使用快捷键处理"));
    }
    if !row.bracketed && paste {
        return Err(invalid("目标不支持安全粘贴"));
    }
    Ok(())
}

pub(super) async fn screen(s: &Session, pane: &str) -> AppResult<String> {
    let r = s.exec(format!("capture-pane -p -t {pane}")).await?;
    let mut lines = r[0]
        .lines
        .iter()
        .rev()
        .skip_while(|l| l.is_empty())
        .take(14)
        .map(|l| String::from_utf8_lossy(l).into_owned())
        .collect::<Vec<_>>();
    lines.reverse();
    Ok(lines.join("\n"))
}
pub(super) async fn preview(s: &Session, peer: &Peer) -> AppResult<Preview> {
    let row = inspect(s, peer).await?;
    let screen = screen(s, &peer.pane_id).await?;
    let problem = guard::readiness(&row.peer.command, &screen)
        .err()
        .or(if !row.bracketed {
            Some("目标未开启括号粘贴")
        } else {
            None
        })
        .map(String::from);
    Ok(Preview {
        screen,
        problem,
        token: String::new(),
    })
}

pub(super) async fn require_same_screen(s: &Session, peer: &Peer, screen: &str) -> AppResult<()> {
    let current = preview(s, peer).await?;
    if let Some(reason) = current.problem {
        return Err(AppError::Invalid(reason));
    }
    if current.screen != screen {
        return Err(invalid("目标画面已变化，请重新检查"));
    }
    Ok(())
}

pub(super) async fn after_paste(s: &Session, peer: &Peer) -> AppResult<()> {
    let row = inspect(s, peer).await?;
    if !guard::is_agent(&row.peer.command) || !row.bracketed {
        return Err(invalid(STALE));
    }
    let text = screen(s, &peer.pane_id).await?;
    if let Some(reason) = guard::forbidden_screen(&text) {
        return Err(invalid(reason));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_paths_and_instances() {
        let line = [
            "host|socket|42|100|$1|101|@2|%3|222",
            "$1",
            "a very long name",
            "%3",
            "claude",
            "0",
            "off",
            "1",
            "0",
            "off",
            "/tmp/a b",
        ]
        .join(protocol::SEP);
        let row = parse(&line).unwrap();
        assert!(!row.paused && row.bracketed && !row.volatile);
        assert_eq!(row.peer.directory, "/tmp/a b");
        assert!(parse(&line.replace("off", "on")).unwrap().paused);
        assert!(validate(&row.peer).is_ok());
        let command = attach(&row.peer);
        assert!(command.contains("attach-session -E"));
        assert!(!command.contains("a very long name"));
        assert!(!command.contains("new-session"));
        assert!(path_expr("~/hello ' 中文").is_ok());
        assert!(path_expr("a\nb").is_err());
        assert!(path_expr("../relative").is_err());
        assert!(!valid_id("$1; echo bad"));
    }
}
