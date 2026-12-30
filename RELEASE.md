## PaneLine Chat

为 tmux 中的 Agent 提供好友列表、分组检索、独立草稿、终端提醒和跨机器文稿转发。可从选文或文件创建多份文稿，逐份确认或一次发送给已就绪的好友。

- **macOS** 下载 `macOS-universal.dmg`，打开后把 PaneLine Chat 拖到「应用程序」。同一安装包支持 Apple Silicon 和 Intel。另提供 ZIP。
- **Windows 10/11 x64** 推荐 `Windows-x64-setup.exe`。MSI 用于偏好 Windows Installer 的场景，任选一种安装即可。
- **首次使用** 打开「＋」选择本机或 SSH 机器，点击「读取会话」。只连接远端时，Windows 无需 WSL。Windows 本地会话使用默认 WSL 发行版内的 tmux。
- **签名和校验** Mac 采用 ad-hoc 签名，未公证。Windows 安装包未使用商业证书签名。系统可能提示无法验证发布者。可将下载文件的 SHA-256 与同页的 SHA256SUMS.txt 比对。
- **转发** 提醒与就绪状态基于终端内容推断。请核对目标与文稿。结果未知时请先查看原会话，不要直接重发。
