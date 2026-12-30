//! The address book: friends (agents you talk to) and groups (named sets of friends), in
//! `<app config dir>/friends.json`; unsent composer text per friend in `drafts.json`.
//! Everything here is local to the Mac. Nothing in it changes a tmux session.
use crate::error::{AppError, AppResult};
use crate::lang::{english, tr};
use crate::types::{Book, Friend, FriendPatch, Group, NewFriend, SentNote};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

const NAME_MAX: usize = 40;
const DRAFT_MAX: usize = 400_000;

pub struct BookStore {
    book: PathBuf,
    drafts: PathBuf,
    sent: PathBuf,
    /// Serialises read-modify-write cycles (Tauri runs commands concurrently).
    lock: Mutex<()>,
}

fn read_json<T: serde::de::DeserializeOwned + Default>(path: &PathBuf) -> AppResult<T> {
    match std::fs::read(path) {
        Ok(b) if !b.iter().all(u8::is_ascii_whitespace) => Ok(serde_json::from_slice(&b)?),
        Ok(_) => Ok(T::default()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(T::default()),
        Err(e) => Err(e.into()),
    }
}

/// Atomic replace (temp file + rename).
fn write_json<T: serde::Serialize>(path: &PathBuf, value: &T) -> AppResult<()> {
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(value)?)?;
    std::fs::rename(&tmp, path)?;
    Ok(())
}

/// A display name (friend or group): trimmed, 1..=40 characters, no control characters.
/// What a name belongs to, in both languages (for error messages).
#[derive(Clone, Copy)]
struct Kind {
    zh: &'static str,
    en: &'static str,
}
const FRIEND: Kind = Kind {
    zh: "好友",
    en: "friend",
};
const GROUP: Kind = Kind {
    zh: "群组",
    en: "group",
};

fn clean_name(name: &str, what: Kind) -> AppResult<String> {
    let n = name.trim();
    if n.is_empty() {
        return Err(AppError::Invalid(if english() {
            format!("the {} name is empty", what.en)
        } else {
            format!("{}名字不能为空", what.zh)
        }));
    }
    if n.chars().count() > NAME_MAX || n.chars().any(char::is_control) {
        return Err(AppError::Invalid(if english() {
            format!(
                "the {} name can have at most {NAME_MAX} characters and no control characters",
                what.en
            )
        } else {
            format!("{}名字最多 {NAME_MAX} 个字符，且不能包含控制字符", what.zh)
        }));
    }
    Ok(n.to_string())
}

fn same(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

fn friend_name_taken(book: &Book, name: &str, except: Option<&str>) -> bool {
    book.friends
        .iter()
        .any(|f| same(&f.name, name) && Some(f.id.as_str()) != except)
}

/// `wanted` if free, else `wanted@host`, else `wanted-2`, `wanted-3`, …
fn unique_friend_name(book: &Book, wanted: &str, host_name: &str) -> String {
    if !friend_name_taken(book, wanted, None) {
        return wanted.to_string();
    }
    let host = host_name.trim();
    if !host.is_empty() {
        let n = format!("{wanted}@{host}");
        if n.chars().count() <= NAME_MAX && !friend_name_taken(book, &n, None) {
            return n;
        }
    }
    (2..)
        .map(|i| format!("{wanted}-{i}"))
        .find(|n| !friend_name_taken(book, n, None))
        .unwrap_or_else(|| wanted.to_string())
}

impl BookStore {
    pub fn new(book: PathBuf, drafts: PathBuf, sent: PathBuf) -> Self {
        Self {
            book,
            drafts,
            sent,
            lock: Mutex::new(()),
        }
    }

    pub fn get(&self) -> AppResult<Book> {
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        read_json(&self.book)
    }

    fn update(&self, f: impl FnOnce(&mut Book) -> AppResult<()>) -> AppResult<Book> {
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut book: Book = read_json(&self.book)?;
        f(&mut book)?;
        write_json(&self.book, &book)?;
        Ok(book)
    }

    /// Add agents as friends; ones already there (same host and key) are skipped. A new friend
    /// counts as seen now: what it did before you added it is not unread.
    pub fn add_friends(&self, items: Vec<NewFriend>, now: i64) -> AppResult<Book> {
        self.update(|book| {
            for it in items {
                if it.host_id.is_empty() || it.key.is_empty() {
                    return Err(AppError::Invalid("a friend needs a host and a key".into()));
                }
                if book
                    .friends
                    .iter()
                    .any(|f| f.host_id == it.host_id && f.key == it.key)
                {
                    continue;
                }
                let wanted =
                    clean_name(&it.name, FRIEND).or_else(|_| clean_name(&it.key, FRIEND))?;
                let name = unique_friend_name(book, &wanted, &it.host_name);
                book.friends.push(Friend {
                    id: uuid::Uuid::new_v4().to_string(),
                    host_id: it.host_id,
                    key: it.key,
                    name,
                    avatar: None,
                    pinned: false,
                    muted: false,
                    last_seen: now,
                    last_used: 0,
                    added_at: now,
                });
            }
            Ok(())
        })
    }

    pub fn update_friend(&self, id: &str, patch: FriendPatch) -> AppResult<Book> {
        self.update(|book| {
            let name = match &patch.name {
                Some(n) => {
                    let n = clean_name(n, FRIEND)?;
                    if friend_name_taken(book, &n, Some(id)) {
                        return Err(AppError::Invalid(if english() {
                            format!("another friend is already named {n:?}")
                        } else {
                            format!("已有好友叫 {n:?}")
                        }));
                    }
                    Some(n)
                }
                None => None,
            };
            if let Some(k) = &patch.key {
                let host = book
                    .friends
                    .iter()
                    .find(|f| f.id == id)
                    .map(|f| f.host_id.clone());
                if k.is_empty()
                    || book
                        .friends
                        .iter()
                        .any(|f| f.id != id && Some(&f.host_id) == host.as_ref() && &f.key == k)
                {
                    return Err(AppError::Invalid(if english() {
                        format!("another friend already stands for session {k:?} on that host")
                    } else {
                        format!("该主机上已有好友对应会话 {k:?}")
                    }));
                }
            }
            let f = book
                .friends
                .iter_mut()
                .find(|f| f.id == id)
                .ok_or_else(|| AppError::Invalid(format!("no such friend: {id}")))?;
            if let Some(n) = name {
                f.name = n;
            }
            if let Some(a) = patch.avatar {
                let a = a.trim().to_string();
                if a.chars().count() > 8 || a.chars().any(char::is_control) {
                    return Err(AppError::Invalid(
                        tr("头像请用一个 emoji", "the avatar must be a single emoji").into(),
                    ));
                }
                f.avatar = (!a.is_empty()).then_some(a);
            }
            if let Some(p) = patch.pinned {
                f.pinned = p;
            }
            if let Some(m) = patch.muted {
                f.muted = m;
            }
            if let Some(k) = patch.key {
                f.key = k;
            }
            if let Some(t) = patch.last_used {
                f.last_used = f.last_used.max(t);
            }
            Ok(())
        })
    }

    /// Remove a friend from the list and from every group, and drop its draft.
    pub fn remove_friend(&self, id: &str) -> AppResult<Book> {
        let book = self.update(|book| {
            book.friends.retain(|f| f.id != id);
            for g in &mut book.groups {
                g.members.retain(|m| m != id);
            }
            Ok(())
        })?;
        self.set_draft(id, "")?;
        Ok(book)
    }

    /// Create (`id` None) or replace a group. Members that are not friends are dropped.
    pub fn save_group(
        &self,
        id: Option<&str>,
        name: &str,
        members: Vec<String>,
    ) -> AppResult<Book> {
        self.update(|book| {
            let name = clean_name(name, GROUP)?;
            if book
                .groups
                .iter()
                .any(|g| same(&g.name, &name) && Some(g.id.as_str()) != id)
            {
                return Err(AppError::Invalid(if english() {
                    format!("another group is already named {name:?}")
                } else {
                    format!("已有群组叫 {name:?}")
                }));
            }
            let mut kept: Vec<String> = Vec::new();
            for m in members {
                if book.friends.iter().any(|f| f.id == m) && !kept.contains(&m) {
                    kept.push(m);
                }
            }
            match id {
                None => book.groups.push(Group {
                    id: uuid::Uuid::new_v4().to_string(),
                    name,
                    members: kept,
                }),
                Some(id) => {
                    let g = book
                        .groups
                        .iter_mut()
                        .find(|g| g.id == id)
                        .ok_or_else(|| AppError::Invalid(format!("no such group: {id}")))?;
                    g.name = name;
                    g.members = kept;
                }
            }
            Ok(())
        })
    }

    pub fn delete_group(&self, id: &str) -> AppResult<Book> {
        self.update(|book| {
            book.groups.retain(|g| g.id != id);
            Ok(())
        })
    }

    /// Friend id -> when its chat was last on screen. Only moves forward.
    pub fn mark_seen(&self, seen: HashMap<String, i64>) -> AppResult<()> {
        if seen.is_empty() {
            return Ok(());
        }
        self.update(|book| {
            for f in &mut book.friends {
                if let Some(&t) = seen.get(&f.id) {
                    f.last_seen = f.last_seen.max(t);
                }
            }
            Ok(())
        })
        .map(|_| ())
    }

    /// Append one line to the sent log (`sent.jsonl`): when, from whom, to whom, how much.
    /// The text itself is not kept: it is in the recipient's terminal and, for a draft, in
    /// its file.
    pub fn log_sent(&self, note: &SentNote, chars: usize, now: i64) -> AppResult<()> {
        use std::io::Write as _;
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut line = serde_json::to_vec(&serde_json::json!({
            "ts": now,
            "from": note.from,
            "to": note.to,
            "source": note.source,
            "chars": chars,
        }))?;
        line.push(b'\n');
        std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.sent)?
            .write_all(&line)?;
        Ok(())
    }

    pub fn drafts(&self) -> AppResult<HashMap<String, String>> {
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        read_json(&self.drafts)
    }

    /// Remember unsent text for a friend; empty text forgets it.
    pub fn set_draft(&self, friend_id: &str, text: &str) -> AppResult<()> {
        if text.len() > DRAFT_MAX {
            return Err(AppError::Invalid(
                tr("草稿太长，无法保存", "the draft is too long to save").into(),
            ));
        }
        let _g = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut all: HashMap<String, String> = read_json(&self.drafts)?;
        let changed = if text.is_empty() {
            all.remove(friend_id).is_some()
        } else {
            all.insert(friend_id.to_string(), text.to_string())
                .as_deref()
                != Some(text)
        };
        if changed {
            write_json(&self.drafts, &all)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (BookStore, PathBuf) {
        let dir = std::env::temp_dir().join(format!("pl-book-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        (
            BookStore::new(
                dir.join("friends.json"),
                dir.join("drafts.json"),
                dir.join("sent.jsonl"),
            ),
            dir,
        )
    }

    fn new(host: &str, key: &str, name: &str) -> NewFriend {
        NewFriend {
            host_id: format!("cfg:{host}"),
            key: key.into(),
            name: name.into(),
            host_name: host.into(),
        }
    }

    #[test]
    fn friends_get_unique_names() {
        let (st, dir) = store();
        assert_eq!(st.get().unwrap(), Book::default());
        let b = st
            .add_friends(
                vec![
                    new("h1", "App", "App"),
                    new("h2", "App", "App"),
                    new("h2", "app", "app"),
                    new("h1", "App", "again"), // same agent: skipped
                    new("h3", "x", "  "),      // empty name: falls back to the key
                ],
                1000,
            )
            .unwrap();
        let names: Vec<&str> = b.friends.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, ["App", "App@h2", "app-2", "x"]);
        assert!(
            b.friends
                .iter()
                .all(|f| f.last_seen == 1000 && f.added_at == 1000)
        );

        let id = b.friends[1].id.clone();
        // rename: trimmed; a taken name (any case) is refused; its own name is fine
        assert!(
            st.update_friend(
                &id,
                FriendPatch {
                    name: Some("app".into()),
                    ..Default::default()
                }
            )
            .is_err()
        );
        assert!(
            st.update_friend(
                &id,
                FriendPatch {
                    name: Some(" ".into()),
                    ..Default::default()
                }
            )
            .is_err()
        );
        let b = st
            .update_friend(
                &id,
                FriendPatch {
                    name: Some(" 音乐 ".into()),
                    avatar: Some("🎵".into()),
                    pinned: Some(true),
                    last_used: Some(5),
                    ..Default::default()
                },
            )
            .unwrap();
        let f = &b.friends[1];
        assert_eq!(
            (f.name.as_str(), f.avatar.as_deref(), f.pinned, f.last_used),
            ("音乐", Some("🎵"), true, 5)
        );
        // avatar "" clears; last_used never goes back; key can't collide on the same host
        let b = st
            .update_friend(
                &id,
                FriendPatch {
                    avatar: Some("".into()),
                    last_used: Some(1),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (b.friends[1].avatar.clone(), b.friends[1].last_used),
            (None, 5)
        );
        assert!(
            st.update_friend(
                &id,
                FriendPatch {
                    key: Some("app".into()),
                    ..Default::default()
                }
            )
            .is_err()
        );
        assert!(
            st.update_friend(
                &id,
                FriendPatch {
                    key: Some("App-new".into()),
                    ..Default::default()
                }
            )
            .is_ok()
        );
        assert!(st.update_friend("nope", FriendPatch::default()).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn groups_seen_and_drafts() {
        let (st, dir) = store();
        let b = st
            .add_friends(vec![new("h", "a", "a"), new("h", "b", "b")], 10)
            .unwrap();
        let (a, bb) = (b.friends[0].id.clone(), b.friends[1].id.clone());

        let b = st
            .save_group(
                None,
                " infra ",
                vec![a.clone(), "ghost".into(), a.clone(), bb.clone()],
            )
            .unwrap();
        assert_eq!(b.groups[0].name, "infra");
        assert_eq!(b.groups[0].members, [a.clone(), bb.clone()]);
        let gid = b.groups[0].id.clone();
        assert!(st.save_group(None, "INFRA", vec![]).is_err());
        assert!(st.save_group(None, "", vec![]).is_err());
        let b = st
            .save_group(Some(&gid), "backend", vec![bb.clone()])
            .unwrap();
        assert_eq!(
            (b.groups[0].name.as_str(), b.groups[0].members.len()),
            ("backend", 1)
        );
        assert!(st.save_group(Some("nope"), "x", vec![]).is_err());

        st.mark_seen(HashMap::from([(a.clone(), 50), (bb.clone(), 5)]))
            .unwrap();
        let b = st.get().unwrap();
        assert_eq!((b.friends[0].last_seen, b.friends[1].last_seen), (50, 10));

        st.set_draft(&bb, "未发送的文稿\n第二行").unwrap();
        assert_eq!(st.drafts().unwrap()[&bb], "未发送的文稿\n第二行");
        // removing a friend takes it out of its groups and drops its draft
        let b = st.remove_friend(&bb).unwrap();
        assert_eq!(b.friends.len(), 1);
        assert!(b.groups[0].members.is_empty());
        assert!(st.drafts().unwrap().is_empty());
        let b = st.delete_group(&gid).unwrap();
        assert!(b.groups.is_empty());

        let note = SentNote {
            from: Some("planner".into()),
            to: "builder".into(),
            source: Some("/a/drafts/x.md".into()),
        };
        st.log_sent(&note, 120, 77).unwrap();
        st.log_sent(&SentNote { from: None, ..note }, 5, 78)
            .unwrap();
        let log = std::fs::read_to_string(dir.join("sent.jsonl")).unwrap();
        let lines: Vec<serde_json::Value> = log
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0]["to"], "builder");
        assert_eq!(
            (lines[0]["chars"].as_u64(), lines[0]["ts"].as_i64()),
            (Some(120), Some(77))
        );
        assert!(lines[1]["from"].is_null());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
