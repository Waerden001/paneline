PaneLine @VERSION@, built from the `claude-dev` branch: instant messaging where the friends are agents in tmux sessions. What it does: README.md on that branch.

**macOS** (Apple silicon and Intel): `PaneLine-@VERSION@-universal.dmg`. The app is not notarized: the first time, right-click it and choose Open, or run `xattr -dr com.apple.quarantine /Applications/PaneLine.app`.

**Windows** (x64): `PaneLine-@VERSION@-windows-x64-setup.exe`. The installer is not signed: in the SmartScreen dialog choose "More info", then "Run anyway". It uses the OpenSSH client that ships with Windows 10 and 11. Shortcuts use Ctrl+Shift where the Mac uses ⌘.

Neither build has been run by its developers yet: both come straight from CI. The Windows build in particular is new.
