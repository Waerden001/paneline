//! Pure text and terminal checks. Ambiguity must keep a forward in the editor.
pub const MAX_BYTES: usize = 256 * 1024;

pub fn validate_text(text: &str) -> Result<(), &'static str> {
    if text.trim().is_empty() {
        return Err("文稿为空");
    }
    if text.len() > MAX_BYTES {
        return Err("文稿超过 256 KiB");
    }
    if text
        .chars()
        .any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
    {
        return Err("文稿含有终端控制字符");
    }
    Ok(())
}

/// Encode a literal as a POSIX printf argument inside an already single-quoted script.
/// Never interpolate a user supplied path or name into either shell or tmux syntax.
pub fn literal(value: &str) -> String {
    use std::fmt::Write;
    let mut result = String::from("\"$(printf ");
    result.push('"');
    for b in value.bytes() {
        write!(&mut result, "\\{b:03o}").unwrap();
    }
    result.push_str("\")\"");
    result
}

const NEEDS_REVIEW: &str = "可能正在等待权限或确认，请前往该好友处理";
pub fn needs_review(screen: &str) -> bool {
    forbidden_screen(screen) == Some(NEEDS_REVIEW)
}

pub fn forbidden_screen(screen: &str) -> Option<&'static str> {
    let bottom = screen
        .lines()
        .rev()
        .filter(|l| !l.trim().is_empty())
        .take(12)
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    let approval = [
        "would you like to",
        "do you want to",
        "allow claude to",
        "approve this",
        "approval required",
        "requires approval",
        "requesting approval",
        "needs approval",
        "need your permission",
        "permission required",
        "yes, proceed",
        "yes, and",
        "yes, allow",
        "allow once",
        "allow this",
        "approve once",
        "esc to cancel",
        "enter to confirm",
        "tab to amend",
        "trust this",
        "confirm execution",
        "允许此次",
        "允许一次",
        "批准一次",
        "是否允许",
        "请求权限",
        "是否继续",
        "需要批准",
        "等待批准",
        "等待审批",
        "是否批准",
        "是否信任",
        "权限请求",
        "允许执行",
        "需要权限",
    ];
    if approval.iter().any(|p| bottom.contains(p)) {
        return Some(NEEDS_REVIEW);
    }
    if [
        "esc to interrupt",
        "esc to stop",
        "ctrl+c to interrupt",
        "ctrl-c to interrupt",
        "按 esc 中断",
        "esc 中断",
    ]
    .iter()
    .any(|p| bottom.contains(p))
    {
        return Some("对方正在工作，请稍后重新检查");
    }
    None
}

pub fn is_agent(command: &str) -> bool {
    let name = command
        .rsplit('/')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        name.as_str(),
        "claude" | "claude-code" | "codex" | "codex-cli"
    )
}

/// A blank Claude/Codex prompt near the bottom is positive evidence. A shell prompt,
/// an existing line of input, a permission dialog or a missing prompt never qualifies.
pub fn readiness(command: &str, screen: &str) -> Result<(), &'static str> {
    if let Some(reason) = forbidden_screen(screen) {
        return Err(reason);
    }
    if !is_agent(command) {
        return Err("无法确认前台是 Claude Code 或 Codex，请打开好友核实");
    }
    for line in screen
        .lines()
        .rev()
        .filter(|l| !l.trim().is_empty())
        .take(5)
    {
        let line = line.trim();
        if let Some(rest) = line.strip_prefix(['❯', '›', '>']) {
            let hint = rest.trim();
            return if hint.is_empty()
                || hint.starts_with("Try \"")
                || hint.starts_with("Try “")
                || matches!(
                    hint,
                    "Explain this codebase"
                        | "Summarize recent commits"
                        | "Implement {feature}"
                        | "Find and fix a bug in @filename"
                        | "Write tests for @filename"
                        | "Improve documentation in @filename"
                        | "Run /review on my current changes"
                ) {
                Ok(())
            } else {
                Err("输入区可能已有文字，请先检查")
            };
        }
    }
    Err("未识别到空闲输入区，请打开好友核实")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn requires_idle_agent() {
        for command in ["claude", "codex"] {
            assert!(readiness(command, "response\n❯ \n────\n? for shortcuts").is_ok());
            assert!(readiness(command, "› Try \"explain\"").is_ok());
            for screen in [
                "› draft",
                "❯\nWould you like to run the following command?",
                "Do you want to proceed?\n❯ 1. Yes",
                "permission required\n❯",
                "等待审批\n›",
                "›\nEsc to interrupt",
                "Running…",
                "1. Allow once\n❯",
            ] {
                assert!(readiness(command, screen).is_err(), "{screen}");
            }
        }
        for command in ["bash", "vim", "node", "zsh", ""] {
            assert!(readiness(command, "❯").is_err());
        }
    }
    #[test]
    fn validate_payloads() {
        assert!(validate_text("中文\n\tMarkdown 'quoted' $HOME").is_ok());
        for bad in ["\n", "a\x1b[201~", "a\rb", "a\0b", "a\u{7f}"] {
            assert!(validate_text(bad).is_err());
        }
        assert!(validate_text(&"x".repeat(MAX_BYTES + 1)).is_err());
    }
    #[cfg(unix)]
    #[test]
    fn paths_are_data() {
        let path = "/tmp/中 文/' \" $HOME ; $(echo nope) #";
        let script = format!("printf %s {}", literal(path));
        assert!(!script.contains('\''));
        let output = std::process::Command::new("sh")
            .args(["-c", &script])
            .output()
            .unwrap();
        assert_eq!(output.stdout, path.as_bytes());
    }
}
