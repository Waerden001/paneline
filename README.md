# PaneLine

和 agent 聊天的即时通信软件：好友是各台机器上 tmux session 里的 agent（Claude Code、Codex，或任何在终端里对话的程序）。
PaneLine 只管"和谁聊、发什么、谁在等我"，不关心 agent 是什么、怎么实现、彼此什么关系。

基于 [Paneline](https://github.com/gmailbob/paneline) 0.4.0 改造（Tauri 2 + SvelteKit + Rust）。聊天区就是原来的
终端加本地输入框：session 活在服务器的 tmux 里，关掉应用或断网都不影响它；输入在本地编辑，回车整段发出。

- 用系统自带的 `ssh` 连接：终端里 `ssh <host>` 能通，这里就能通。
- 服务器只需要 `sshd` 和 `tmux` 3.x。PaneLine 在每台主机上只留一个空闲的 `_paneline` session。
- 代码层面的约定见 [DESIGN.md](DESIGN.md)。

## 概念

|          |                                                                                                                |
| -------- | -------------------------------------------------------------------------------------------------------------- |
| **好友** | 某台主机上的一个 agent（一个 tmux session 组，或一个单独的 session）。有全局唯一的名字、头像，可置顶、免打扰。 |
| **群组** | 一个名字加一组好友，只用来组织和筛选；一个好友可以在多个群组里。每台主机另有一个自动群组。                     |
| **转发** | 把一段文字（选中的内容、主机上的文稿文件、或 agent 自己备好的卡片）经你确认后发给另一个好友。                  |

主机和密钥只在添加好友、新建好友、搜索和"主机"页里出现。

## 使用

1. **主机**（左栏底部）：主机来自 `~/.ssh/config`，也可以手动添加或粘贴一条 `ssh …` 命令。先 **Test**，再加载它的 session。
2. **＋ → 添加已有会话**：列出各主机上还不是好友的 agent，勾选添加。**＋ → 新建好友**：选主机、工作目录和启动命令
   （`claude` / `codex` / 自定义），PaneLine 新建 session 并加为好友。
3. 点一个好友开始聊天。**Enter** 发送，**Shift+Enter** 换行，**↑/↓** 翻本地历史。短的单行文字按键入方式发送，
   长的或多行的按粘贴发送，所以多行内容到 agent 那里是一条消息。草稿按好友保存。
4. 左栏每一行：头像、名字、agent 当前的话题、最近活动时间。**工作中**有动态标记（持续有输出才算，空闲程序偶尔的
   自刷新不算）；**红点**表示它说完了一轮或在等你（上次查看之后）。置顶的好友排在最前、始终保持连接，并在变成未读时
   发系统通知；其余按最近一次互动排序：你给它发了消息，或者它刚回复完一轮。
5. **群组**：左栏顶部的标签用于筛选；在好友的菜单里加入或移出群组。
6. **直通模式**（`Ctrl+\``，或输入框右下角的"直通"按钮）把每个按键直接发给远端，用于回答权限菜单、Ctrl-C、Tab、
方向键和全屏程序。再按一次回到输入框。
vim、less 这类程序切到全屏时会自动进入直通；agent 自己的全屏界面（如 Codex）不会，照常用输入框。
有些程序（如 Codex）会接管鼠标。输入框模式下鼠标仍归终端：拖动选中文字（`Ctrl+C`/`⌘C`复制，或点"转发"），
滚轮交给该程序滚动它自己的界面。直通模式下鼠标全部交给程序；这时按住`Shift` 拖动仍可选中文字。
7. **输入区的高度可以拖动**：拖输入框上沿调整它和终端的比例，双击恢复默认。
8. **外观与语言**（左栏底部的调色板按钮）：16 套配色，整个窗口（不只是终端）跟随所选配色；界面语言可在中文和
   English 之间切换；终端字体和字号也在这里。

快捷键（Windows 上把 `⌘` 换成 `Ctrl+Shift`）：`⌘K` 搜索好友（未添加的 session 也能搜到，点开即添加），`⌘J` 回到输入框，`⌘N` 新建好友，
`⌘T` 新建 tmux 窗口，`⌘1…9` 切换窗口，`⌘+ / ⌘− / ⌘0` 调整终端字号。

同一个 session 也在别处打开时（比如另一个终端里 `tmux attach`），终端的大小跟随你最后在用的那一处：
PaneLine 的聊天进入视野、窗口回到前台或改变大小时，会把大小要回来。同一时间只运行一个 PaneLine，
再次启动会显示已有的窗口；退出时会断开它在各主机上的全部连接。

删除好友只是把它移出列表，session 照常运行；"结束会话"才会终止它，并且需要确认。

## 语音输入

输入框右下角的麦克风按钮（或 `⌘D`）：点一下开始说，再点一下结束，识别出的文字落在输入框的光标处，改完再按 Enter 发送。
语音不会自己发送任何东西；直通模式下没有这个按钮。

识别方式在语音设置里选（麦克风按钮旁的齿轮）：

- **本地识别**（默认）：应用内置 whisper.cpp，音频不出本机。首次使用先下载一个模型（从 Hugging Face，连不上时自动换镜像站）：
  `large-v3-turbo`（574 MB，准确；Apple silicon 上约 1 秒，没有 GPU 的机器上一段 10–15 秒的话约 6–8 秒）或
  `small`（190 MB，约 2 秒，但错字明显更多）。
- **识别服务**：填一个 OpenAI 兼容的转写接口地址（如你自己带 GPU 的机器上的服务）。这时音频会发往该地址。
- **常用词**：把你常说的名字和术语列在这里，识别器会按这里的写法拼写（默认已有 tmux、session、agent 等）。
- **语言**：跟随界面、中文、English 或自动检测（较慢）。

第一次录音时系统会询问麦克风权限。

## 转发

输入框右下角的 **转发** 按钮打开转发框：正文可以是在终端里选中的文字、手写的内容，或者从主机上读出的文稿文件
（路径相对该好友的工作目录，也可以是绝对路径或 `~/…`）。选一个或多个收件人后，每个收件人生成一张卡片，进入左栏底部的
**待发送** 面板。此时什么都还没发。

在待发送面板里，每张卡片的正文可以改，收件人可以换，然后逐张 **发送**，或者 **全部发送**。发出去的就是卡片上的正文，
原样进入对方的输入框并回车。以下情况会拒绝发送并说明原因，卡片保留，处理完再点发送：

- 对方停在"回车即选择"的提示上（权限审批、计划确认、y/n）。这时对方会亮红点。
- 对方的窗口里是 shell 而不是 agent（文稿会被当成命令执行）。
- 对方处于 tmux 复制模式，或者离线。

agent 也可以自己备好卡片。在"主机"页给一台主机安装 `paneline` 命令后，agent 在自己的 session 里执行：

```bash
paneline send builder -f drafts/release-checklist.md   # 或者把正文从标准输入传入
paneline who                                                   # 可以发给谁
```

这条命令不投递任何东西，只在 PaneLine 的待发送面板里生成一张等你确认的卡片。

## 下载

发布页：<https://github.com/Waerden001/paneline/releases>，本分支的版本以 `claude-v` 开头（标为 pre-release）。

- **macOS** 11 及以上（Apple silicon 与 Intel 通用）：`PaneLine-<版本>-universal.dmg`。应用没有公证，第一次打开要右键选"打开"，
  或执行 `xattr -dr com.apple.quarantine /Applications/PaneLine.app`。macOS 默认的文件系统不区分大小写，
  所以 `PaneLine.app` 和上游的 `Paneline.app` 不能同时放在 `/Applications`；两者的配置目录不同，互不影响。
- **Windows**（x64）：`PaneLine-<版本>-windows-x64-setup.exe`。安装包没有签名，SmartScreen 提示时选"更多信息 → 仍要运行"。
  使用 Windows 10 / 11 自带的 OpenSSH 客户端。快捷键把 `⌘` 换成 `Ctrl+Shift`（如 `Ctrl+Shift+K` 搜索），
  终端里复制用 `Ctrl+Shift+C`。没有"本机"主机（Windows 上没有 tmux）。

Windows 上终端用 WebGL 渲染（滚动更稳）；如果显示异常，可在开发者工具里执行
`localStorage["paneline.renderer"] = "dom"` 后重启，退回 DOM 渲染。

## 构建与发布

```bash
npm install
npm run tauri dev        # 开发（热重载；dev server 只绑定 127.0.0.1:1420）
scripts/build-mac.sh     # Mac 上：通用包（ad-hoc 签名），打包到 dist/ 并安装到 /Applications
npx tauri build --bundles nsis   # Windows 上：安装包在 src-tauri/target.noindex/release/bundle/nsis/
```

需要 Node 22、Rust stable（1.92 以上）。

发布由 GitHub Actions 完成（`.github/workflows/claude-release.yml`）：把 `src-tauri/tauri.conf.json`、
`src-tauri/Cargo.toml`、`package.json` 里的版本号改成新版本并提交到 `claude-dev`，然后

```bash
git tag claude-v0.5.1 && git push origin claude-v0.5.1
```

工作流先核对 tag 与版本号一致，再在 GitHub 的 macOS 和 Windows 机器上各自构建，把 dmg、zip 和 exe 挂到该 tag 的
pre-release 上。这个仓库的 `main` 分支和 `v*` tag 属于另一个 PaneLine 变体，两边的工作流文件名、tag 前缀都不同，互不触发。

## 开发

```bash
cd src-tauri
cargo test --no-default-features      # 单元测试 + 端到端测试（需要 tmux；每个测试用自己的临时 tmux server）
cd .. && npm run check                # Svelte / TypeScript 检查
npm run dev                           # 在浏览器里用 mock 后端看界面
scripts/check-mac.sh                  # 在 Linux 上对 macOS 构建做类型检查和 clippy
scripts/check-win.sh                  # 同上，针对 Windows
```

不带 `app` 特性时，`src-tauri` 是不依赖 WebKit 的纯后端库，可以在 Linux 服务器上构建和测试。
端到端测试绝不会连到本机默认的 tmux server，原因和做法见 DESIGN.md 的 "Test safety rule"。

## 数据存在哪里

都在 Mac 上的 `~/Library/Application Support/dev.waerden.paneline/`：`connections.json`（手动添加的主机）、
`settings.json`、`friends.json`（好友与群组）、`drafts.json`（未发送的草稿）、`sent.jsonl`（转发记录：时间、谁到谁、
长度，不含正文）。

在服务器上：一个空闲的 `_paneline` session；好友的 session 上有一个 `@paneline_id` 选项（改名后还能认出它）；
以及你选择安装时的 `~/.local/bin/paneline`。

## 已知限制

- 一个窗口有多个 pane 时一次只显示一个。
- 未知主机指纹和密钥口令不在应用内处理：先在终端里 `ssh` 一次，或使用 ssh-agent。
