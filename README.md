# PaneLine Chat

PaneLine 把 tmux 中的 Agent 放进一份平等的好友列表。选择好友即可回到它的终端，直接写消息或帮另一位好友转交文稿。机器仅用于连接和检索，分组仅用于筛选。

基于 Zhiyu Zhou 的 [Paneline](https://github.com/gmailbob/paneline) 0.4.0（`3b5c391`）。macOS 包名为 `PaneLine Chat.app`，应用标识为 `dev.waerden.paneline.chat`。与原版使用不同的路径和配置。

[主界面](docs/screenshots/home.png) · [两份文稿与审批拦截](docs/screenshots/forward.png) · [深色紧凑窗口](docs/screenshots/compact.png)

截图来自浏览器模拟会话。实际桌面应用第一次打开时通讯录为空。

## 下载

打开 [GitHub Releases](https://github.com/Waerden001/paneline/releases/latest)，选择对应平台。

| 平台                           | 首选                    | 备选                  |
| ------------------------------ | ----------------------- | --------------------- |
| macOS · Apple Silicon 和 Intel | `macOS-universal.dmg`   | `macOS-universal.zip` |
| Windows 10/11 · x64            | `Windows-x64-setup.exe` | `Windows-x64.msi`     |

Mac 版使用 ad-hoc 签名，未公证。Windows 版未使用商业证书签名。请从本仓库下载并对照同页的 `SHA256SUMS.txt` 核实完整性。两台电脑可以连接同一远端会话，本地好友、分组和草稿各自独立。

远端机器需具备 SSH 和 tmux 3.x。Windows 客户端使用 OpenSSH，只有使用本机 tmux 时才需要 [WSL](https://learn.microsoft.com/windows/wsl/install) 和默认 Linux 发行版内的 tmux。Windows 本机项目目录及「从对话机器读取」使用 WSL 路径，普通文件选择器仍读取 Windows 文件。macOS 本机使用原生 tmux。

## 第一轮使用

下文的 ⌘ 快捷键在 Windows 上对应 Ctrl。直通模式下优先把 Ctrl 组合键交给终端。

1. 用 **⌘N** 打开添加好友窗口。选择本机或 SSH 别名，或点「配置 SSH」输入主机、用户、端口、跳板机和密钥路径。先在系统终端核对并信任新主机的公钥，按需将密钥加载进 ssh-agent。应用不保存密钥内容。
2. **加入已有会话**。点击「读取会话」，按项目目录、会话名或程序过滤，勾选窗格并修改显示名。全选遇到多窗格且无法唯一判断 Agent 时会留给用户选择。重复绑定同一窗格会被拒绝。不同机器上的同名会话可以取不同别名。
3. **新建会话**。指定已有的项目目录、独立 tmux 名和 Claude Code、Codex 或仅终端。新进程需在目标机器的非交互 PATH 可用。启动后在终端内完成登录或目录授权。
4. 右键好友或点击标题栏的「•••」可修改头像、名字、分组、置顶、静音和绑定。移出好友只改变本机通讯录。置顶好友启动时常驻连接。普通好友首次打开时连接，超过 12 条连接时优先回收闲置连接，保护正在发送、置顶和待关注的目标。未连接时无法接收实时提醒。
5. **⌘F** 找好友。**⌘K** 回到编辑区。**Enter** 发送，**Shift+Enter** 换行。方向键、Esc、数字等终端菜单操作放在「快捷键」中。按 **Ctrl + 反引号** 切换键盘直通，切换好友时恢复编辑模式。空草稿不会提交回车。
6. Windows 请在草稿框使用 [Win + H 系统语音输入](https://support.microsoft.com/en-us/accessibility/windows/use-voice-typing-to-talk-instead-of-type-on-your-pc)，可用性及网络处理取决于 Windows 设置。macOS「听写」提供中文和英文，按停止后将识别结果插入当前草稿，可编辑再发送。切换好友或关闭窗口会取消录音。最长约 55 秒。只在系统支持对应语言的[设备端识别](https://developer.apple.com/documentation/speech/sfspeechrecognitionrequest/requiresondevicerecognition)时录音，不可用时可自行使用 macOS 的听写键。

## 转发文稿

**⌘J** 或「转发文稿」打开当前好友独立的审稿窗口。以下几种来源可以混用。

- 拖选终端文字，点击转发。未选文字时可从输入框复制草稿，也可在审稿区直接开始写。
- 选择一个或多个本机文件。也可在「从对话机器读取」中输入该机器的绝对路径或以 `~/` 开头的路径。只读 UTF-8 文本，每份上限 256 KiB。不会改动原文件。
- 在审稿区逐份编辑、选收件人并检查目标终端画面。审定什么文字就发什么文字，不添加隐藏的指令、来源或上下文。换行统一为 LF 后由 tmux 处理为终端粘贴。
- 每份可单独确认。批量确认只包含屏幕列出的就绪目标。给同一位好友的多份稿件一次只投递第一份，后面的需要重新检查。不同收件人各自显示结果。
- 遇到权限菜单、输入区已有文字、正在工作、未知程序、连接中断、同步窗格输入等，转发会尝试拦截。被拦截的稿件可保留在当前应用内，查看并处理收件人的原始终端后返回来源好友，重新检查并确认发送。不会自动补发或批准。所有好友都走同一个流程，无额外发件工具或服务端守护进程。

## 状态和边界

- 名字用于查找。绑定由机器配置、tmux 实例、session、window 和 pane 等标识共同定位。已有好友仅使用精确附着。同名重建后需要显式重新绑定。首版面向每个系统账号的默认 tmux socket。
- 每次投递使用五分钟有效的单次预览。写入前核对原连接、窗格、画面和状态。终端是共享的，其他客户端的输入和 CLI 自身的界面变化仍可能与投递竞争。权限检测是保守的文本规则，存在漏判和误判。请先核对预览，避免在另一终端同时向同一个窗格打字。
- 「已写入终端」只表示 tmux 完成输入和回车，Agent 的接收、执行及任务交付要在对话中核实。「结果未知」请核实是否已经进入终端，应用不自动重试。
- 当前自动就绪检查识别 Claude Code、Codex 的部分常见提示符。其他程序可直接在原终端交互。tmux 3.2a 缺少粘贴状态字段，遇到已识别的 Agent 时由 tmux 的 `paste-buffer -p` 处理括号粘贴。无统一的跨 CLI 输入框状态接口。
- 后台普通输出显示灰点。铃声、OSC 9 / 777 和部分疑似权限请求显示红点。通知只包含名字和通用提示。点击查看不等于批准。关闭窗口后仍可在菜单栏或系统托盘找回和退出。
- 通讯录、分组、SSH 配置引用、最近交谈时间和偏好保存在应用配置目录。未发送的草稿、审稿副本和本次终端历史只在进程内保留，退出应用会丢弃。tmux、SSH 和 Agent 自身可能单独留存内容。
- 应用使用系统 SSH，开启严格主机密钥检查并关闭 SSH agent、端口和 X11 转发。只访问用户指定的目标，无需开放接收端口。只使用自己信任的 SSH 配置和远端。前端预览服务绑定回环地址。

## 开发和发布

准备 Node 22.18 以上、稳定版 Rust 及 [Tauri 平台依赖](https://v2.tauri.app/start/prerequisites/)。执行 `npm ci` 和 `npm run tauri -- dev` 启动桌面开发版。

本地构建 Mac 通用包先安装两个 Mac target，执行 `./scripts/build-mac.sh --universal`。Windows x64 在 PowerShell 执行 `./scripts/build-windows.ps1`。产物写入 `dist/`，不自动安装。

[统一发布工作流](.github/workflows/release.yml) 从同一个提交并行测试和构建两个平台。版本使用 `package.json` 的版本号，`node scripts/version.mjs` 检查前后端清单和锁文件。推送一致的 `vX.Y.Z` 标签触发发布。也可从 main 手动运行工作流并勾选 publish，在两端都成功后创建版本标签和 Release。未勾选时仅验证构建。已发布的版本不可覆盖。

## 验证

```sh
npm test
npm run check
npm run build
cd src-tauri
cargo test --locked --no-default-features
cargo clippy --locked --no-default-features --all-targets -- -D warnings
```

Rust 无界面测试需要 tmux 和 C 编译器。集成测试使用独立临时 HOME、独立 tmux socket 和模拟终端程序，验证真实按键字节、长稿、审批拦截、重复投递及同名重建。不会调用真实 Claude Code 或 Codex。与特定服务器有关的旧测试默认跳过。

浏览器模式仅用于界面验证。执行 `npm run dev` 后访问 `http://127.0.0.1:1420`，加上 `?mockView=empty` 可模拟首次启动。已有静态构建时也可执行 `python3 -m http.server 4187 --bind 127.0.0.1 --directory build`。将 Playwright 和 Chromium 安装在独立测试环境中、确保 Node 可解析 playwright 模块后，另一个终端执行 `node tests/browser.cjs` 测试端口 4187。开发服务器使用 `PANELINE_TEST_PORT=1420 node tests/browser.cjs`。
