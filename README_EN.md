<div align="center">
  <img src="./src/assets/app-icon.png" alt="NVV-Link Logo" width="108" height="108" />

  <p><a href="./README.md">简体中文</a> &nbsp;|&nbsp; <strong>English</strong></p>

  <h1>NVV-Link (nvv-link)</h1>

  <p><strong>A lightweight, zero-configuration, cross-platform LAN peer-to-peer instant messenger compatible with Chinese domestic OS ecosystems</strong></p>

  <p>
    <a href="./LICENSE">
      <img src="https://img.shields.io/badge/License-AGPL--3.0-blue.svg?style=flat-square" alt="AGPL-3.0 License" />
    </a>
    <img src="https://img.shields.io/badge/Version-v1.2.8-1677FF?style=flat-square" alt="Version" />
    <img src="https://img.shields.io/badge/Windows-10%20%2F%2011%20(x64)-0078D6?style=flat-square&logo=windows&logoColor=white" alt="Windows" />
    <img src="https://img.shields.io/badge/macOS-Planned-999999?style=flat-square&logo=apple&logoColor=white" alt="macOS" />
    <img src="https://img.shields.io/badge/Linux-Ubuntu%20%2F%20Debian-FCC624?style=flat-square&logo=linux&logoColor=black" alt="Linux" />
    <img src="https://img.shields.io/badge/UOS-x64%20%2F%20ARM64-E11D48?style=flat-square" alt="UnionTech UOS" />
    <img src="https://img.shields.io/badge/Kylin-Compatible-059669?style=flat-square" alt="Kylin OS" />
    <img src="https://img.shields.io/badge/Protocol-IPMsg%20%2F%20FeiQ%20(2425)-F59E0B?style=flat-square" alt="IPMsg Protocol Compatible" />
  </p>

  <p>
    <a href="https://github.com/moryHub/nvv-link">⭐ GitHub Repo</a>
    &nbsp;·&nbsp;
    <a href="https://gitee.com/moryHub/nvv-link">🚀 Gitee Mirror</a>
    &nbsp;·&nbsp;
    <a href="https://github.com/moryHub/nvv-link/releases">📦 Releases</a>
    &nbsp;·&nbsp;
    <a href="https://github.com/moryHub/nvv-link/issues/new">💬 Feedback / Issue</a>
    &nbsp;·&nbsp;
    <a href="https://moryhub.com">🌐 Official Site · MoryHub</a>
  </p>
</div>

---

## 📋 Multi-Platform & Domestic OS Support Matrix

Based on `electron-builder.yml` and `scripts/build-deb.mjs`, the following operating systems and CPU architectures are currently supported:

| Platform Category | Supported OS | Architecture | Package Format | Build Script / Status |
| :--- | :--- | :--- | :--- | :--- |
| **Windows Desktop** | Windows 10 / 11 (Win7 not supported) | `x64` | Installer (`setup.exe`)<br />Portable (`portable.exe`) | `npm run build:win` (Supported) |
| **Domestic Linux (Xinchuang)** | UnionTech UOS, Kylin OS, Deepin | `x86_64 (amd64)` | `.deb` installer | `npm run build:uos-x64` (Supported) |
| **Domestic Linux (Xinchuang)** | UnionTech UOS, Kylin OS (Phytium / Kunpeng) | `ARM64 (arm64)` | `.deb` installer | `npm run build:uos-arm64` (Supported) |
| **General Linux Desktop** | Ubuntu / Debian / CentOS, etc. | `x86_64` | `.AppImage` / `.deb` | `npm run build:uos-x64:appimage` (Supported) |
| **Web / Central Server Mode** | Modern Browsers (Chrome / Edge / Firefox) | Cross-platform | Static Web + `ws` server | `npm run build:web` / `npm run dev:server` |
| **macOS** | macOS (Intel & Apple Silicon) | `x64` / `arm64` | — | Planned (can be built from source) |

> ℹ️ **Note on Windows 7**: The desktop app is built on Electron 33 (which has dropped official support for Win7/Win8). If you still have Windows 7 machines on your intranet, we recommend using **Web Mode** (via browsers such as `Chrome 109`) or keeping IPMsg / FeiQ connected via the **`2425` compatibility protocol**.

> 💡 **Serverless Cross-Subnet Discovery**
>
> For enterprise intranets with multiple VLANs or subnets (e.g., `172.16.x.x` ↔ `172.26.x.x`) where UDP broadcast cannot traverse routers, NVV-Link supports **shorthand subnet prefixes** under **Settings → System → Whitelist Subnets**:
> - Enter `172.16` to automatically match `172.16.0.0/16`
> - Enter `192.168.10` to automatically match `192.168.10.0/24`
> - The engine combines **UDP broadcast (`41234/UDP`) + directed unicast subnet scan + HTTP `/p2p/ping` (`3001/TCP`)** with peer hints (`peerHints`), enabling automatic cross-subnet discovery and direct connection without deploying a central server.

---

## 🌐 Multi-Language Support Matrix

Powered by the built-in lightweight i18n dictionary (`src/utils/i18n.js`) and Electron `electronLanguages` packaging configuration, the following UI languages are supported and can be switched in real time under **Settings → System → Interface Language**:

| Language | Code | Coverage | Status |
| :--- | :--- | :--- | :--- |
| **简体中文** | `zh-CN` | Main UI, all settings & feature modals, system notifications, standalone screenshot/remote-control/shatter windows, and installer language packs | ✅ Full Support (Default) |
| **繁體中文** | `zh-TW` | Main UI, all settings & feature modals, system notifications, standalone screenshot/remote-control/shatter windows, and installer language packs (with regional term localization) | ✅ Full Support |
| **English** | `en-US` | Main UI, all settings & feature modals, system notifications, standalone screenshot/remote-control/shatter windows, and installer language packs | ✅ Full Support |
| **Other Languages** | `ja-JP` / `ko-KR`, etc. | — | 💡 Requests welcome via Issues |

> 💡 **Need another language?** If you need Japanese, Korean, or any other language, feel free to submit a request on [GitHub Issues](https://github.com/moryHub/nvv-link/issues) or [Gitee Issues](https://gitee.com/moryHub/nvv-link/issues). We will prioritize localization based on community feedback.

---

## ✨ Core Features

### 1. 🌐 Zero-Config LAN Networking & Contact Management
- **Smart Multi-NIC Detection**: Bind a specific physical NIC IP or listen on `0.0.0.0` in System Settings, while automatically filtering out virtual adapters such as Docker, VMware, and WSL.
- **Real-Time Presence**: Millisecond-level online/offline detection across local and whitelisted subnets, supporting **Online / Busy / Away** status switching and one-click network refresh.
- **WeChat-Style Contact Management**:
  - Set custom **Contact Remarks / Aliases** (editable from profile cards, user info dialogs, and contact/chat context menus; supports alphabetical grouping and global search by remark).
  - Contact context menu supports **Send Message, Nudge, Set Remark, View Profile, and Delete Contact**.
  - Optional **Auto-remove contacts offline for N days** (toggle + configurable days) to periodically clean up departed or reassigned terminals while keeping chat history intact.

### 2. 💬 Efficient Workplace Messaging
- **1-on-1 & Group Collaboration**:
  - **1-on-1 Chat**: Real-time read/unread receipts, window shake alerts (30-second anti-spam cooldown), and live typing indicators.
  - **Group Chat**: Group announcements with draggable height, owner controls to remove members or disband groups, per-message read/unread member breakdown, pinned group messages, `@member` / `@all` mentions (with timestamped tombstone sync to prevent offline peers from re-adding removed members).
- **Rich Media & Message Actions**:
  - Built-in cross-platform color Emoji picker and **Favorite Stickers** panel (right-click any image to save as favorite), with subtle micro-animations for single-emoji messages.
  - Paste screenshots directly with `Ctrl+V`, send mixed multi-image + text messages, quote-reply, forward individually or merged, and recall/re-edit within 2 minutes.
- **LAN P2P Remote Assistance**:
  - Request remote control or invite a colleague to assist with your screen directly inside a 1-on-1 chat over pure LAN P2P streaming.
  - Choose between **View & Control** or **View Only** upon authorization; the controlled side can pause control or disconnect with one click at any time.
- **Snipaste-Style HD Screenshot**:
  - Trigger 1:1 physical-pixel region capture via global hotkey (default `Alt+A`) or toolbar, complete with rectangle, arrow, brush, text annotations, magnifier color picker, and pin-to-desktop floating stickers.
- **Fun Interactions & Global Search**:
  - Double-click an avatar or right-click **Nudge**, with customizable nudge suffixes and full-screen glass-shatter animation effects.
  - Press `Ctrl+Alt+F` to search contacts, groups, and chat history in a right-hand drawer filterable by sender, date, and message type.

### 3. 📁 High-Speed LAN File & Folder Transfer
- **Full-Speed P2P Streaming**: Direct LAN HTTP streaming without passing through public networks or central servers—no file size limit and zero-copy read/write for large files.
- **Folder Transfer**: Send folders via the toolbar button, drag-and-drop, or copy-paste (up to 500 files per batch), recursively preserving relative directory structures with path-traversal protection.
- **Auto-Receive & Archive Management**:
  - Configure an auto-receive directory with automatic size-limit protection; received files are organized into subfolders by `Sender Name + IP`.
  - Dedicated **Chat Files** manager to browse and locate files by All / Recent / Sender / Chat Session / Category (Documents, Spreadsheets, Presentations, Archives, Audio, Apps) and open containing folders in one click.
- **Sharded Incremental Persistence**: Uses a `meta.json` + `sessions/*.jsonl` + `media/` (SHA1-deduplicated) architecture with primary/backup dual-directory redundancy, custom storage paths, and one-click JSON export/import.

### 4. 🔒 Security, Privacy & Desktop Productivity
- **Theme Switching**: Switch between Light, Dark, or Auto (follow system) appearance with high-contrast adjustments across avatar borders, message bubbles, and built-in tools.
- **Global Hotkeys**: Customize shortcuts to show/hide the main window (default `Alt+W`) and capture screenshots (default `Alt+A`).
- **One-Click Screen Lock**: Configure a lock password, auto-lock on startup, or lock immediately from the sidebar/menu to protect workspace privacy when stepping away.
- **WeChat-Style System Tray & Hover Preview**: Minimize to tray on close, blink tray icon on unread messages, and hover over the tray icon for a rich unread-message preview popup (showing avatars, names, message snippets, unread badges, jump-to-chat, and dismiss-all).

### 5. 🧩 Productivity Tools & Open Plugin System
The left sidebar includes a **Tools** workspace supporting multi-tab execution and **My Favorites** pinning (click `...` on any card to pin/unpin):
- **5 Built-In Ready-to-Use Tools**:
  - **Quick Notes**: Minimalist list + editor layout with color tags, pinning, search, and offline auto-save.
  - **Todo & Daily Report**: Check off today's tasks and generate structured Markdown/plain-text daily reports to copy or send directly to a lead or group.
  - **LAN Quick Poll**: Single/multi-choice, anonymous/named polls pushed to selected colleagues or the whole subnet with live progress and vote counts—no more "+1" spam.
  - **JSON / Text Diff**: JSON formatting, minifying, recursive key sorting, syntax validation, and side-by-side line diff highlighting.
  - **Codec & File Checksum**: Base64 / URL / Unicode / timestamp conversion plus local drag-and-drop MD5 / SHA-1 / SHA-256 / SHA-512 calculation and hash comparison.
- **Open Plugin Architecture (Zero-Compile Hot Reload)**:
  - Drop any standalone HTML/CSS/JS offline tool folder into the local plugins directory (Windows: `%APPDATA%/nvv-link/plugins`; Linux / UOS: `~/.config/nvv-link/plugins`; or click **Import Plugin** / **Plugins Folder** in the workspace) and click **Refresh** to run it in a sandboxed tab.
  - A plugin folder only needs an entry page (default `index.html`) and a `manifest.json`:
    ```json
    {
      "id": "my-intranet-tool",
      "name": "My Intranet Tool",
      "description": "One-line description of what the tool does",
      "category": "Daily Office",
      "version": "1.0.0",
      "icon": "🛠️",
      "entry": "index.html"
    }
    ```

---

## 🤝 Legacy LAN Protocol & Third-Party Compatibility

Many enterprises still have terminals running **IPMsg**, **FeiQ**, or **NeiWangTong**. NVV-Link includes a full **IPMsg protocol compatibility engine (default port `2425`)** so teams can transition smoothly without replacing every client at once:

- **Bidirectional Discovery**: Automatically discovers online IPMsg / FeiQ / NeiWangTong users via `2425` UDP broadcast and cross-subnet unicast scanning, labeling their protocol in the contact list.
- **Smart Encoding Negotiation**: Automatically handles both modern **UTF-8 (`IPMSG_UTF8OPT`)** and legacy **GBK** encodings to eliminate garbled Chinese characters across client versions.
- **Bidirectional Messaging & File Transfer**: Supports 1-on-1 text (quote replies gracefully fall back to plain-text prefixes), images, and local files over TCP `2425`; folders are transferred file-by-file for compatibility.
- **Port Conflict Diagnostics & One-Click Recovery**: Built-in `2425` port occupancy check (identifies occupying PID), **Release & Restore Compatibility** action, firewall/cross-subnet self-test, and firewall rule command generator.

### Comparison with Legacy LAN Messengers

| Dimension | Legacy Clients (IPMsg / FeiQ / Old NeiWangTong) | NVV-Link (nvv-link) |
| :--- | :--- | :--- |
| **UI & HiDPI Scaling** | Dated UI, blurry on high-DPI displays | Modern 3-column desktop UI with crisp 1:1 vector scaling |
| **Domestic Linux (Xinchuang)** | Usually no official ARM64 / UOS `.deb` or prone to crashes | Native UnionTech UOS / Kylin OS support (`x64` & `arm64` `.deb`) |
| **Cross-Subnet Discovery** | Manual peer addition or complex broadcast relay setup | Shorthand subnet whitelist (e.g., `172.16`) auto-scan + port check |
| **Group Chat & Messaging** | Basic group chat; no recall/re-edit, read receipts, or merged forward | Full announcements, group files, read lists, recall/re-edit, `@mentions`, merged forward |
| **Screenshot & File Manager** | Basic capture; received files scattered across folders | Snipaste-style HD annotation/pinning + dedicated Chat Files manager |
| **Security & Maintenance** | Closed-source, unmaintained, potential security/compatibility risks | Fully open-source under AGPL-3.0 with sharded incremental persistence |

---

## 🚀 Quick Start & Developer Build Guide

### End Users: Download & Run

1. **Download**: Get the installer for your OS from [GitHub Releases](https://github.com/moryHub/nvv-link/releases) or [Gitee Releases](https://gitee.com/moryHub/nvv-link/releases).
2. **Windows**:
   - Run `nvv-link-x.x.x-win-x64-setup.exe` for the installer, or `nvv-link-x.x.x-win-x64-portable.exe` for the portable edition.
   - When prompted by Windows Firewall on first launch, **allow access on Private/Public networks**. If configuring manually, allow **`3001/TCP`** (P2P messaging & file transfer), **`41234/UDP`** (LAN discovery), and **`2425/UDP & TCP`** (IPMsg compatibility).
3. **UnionTech UOS / Kylin OS**:
   - Double-click the `.deb` package to install via the system installer, or run in terminal:
     ```bash
     sudo apt install ./nvv-link_1.2.8_amd64.deb
     # For ARM64 (Phytium / Kunpeng):
     sudo apt install ./nvv-link_1.2.8_arm64.deb
     ```
   - For `.AppImage`, grant execute permission first:
     ```bash
     chmod +x nvv-link-*.AppImage && ./nvv-link-*.AppImage --no-sandbox
     ```

---

### Developers: Build from Source & Package

#### Prerequisites
- **Node.js** `>= 18` (LTS 20+ recommended)
- **npm** `>= 9`

#### 1. Clone & Install Dependencies
```bash
git clone https://github.com/moryHub/nvv-link.git
cd nvv-link
npm install
```

#### 2. Local Development & Testing
```bash
# Start Vite + Electron desktop dev environment with hot reload
npm run dev:electron

# Start Web frontend dev server only
npm run dev

# Start optional centralized WebSocket server (default port 3001)
npm run dev:server

# Run Vitest unit tests
npm test
```

#### 3. Multi-Platform Production Builds (from `package.json`)
```bash
# Build Windows (x64 NSIS installer + portable executable)
npm run build:win

# Build UnionTech UOS / Debian x86_64 (.deb)
npm run build:uos-x64

# Build UnionTech UOS / Kylin ARM64 (.deb)
npm run build:uos-arm64

# Build generic Linux x86_64 (.AppImage)
npm run build:uos-x64:appimage

# Build static Web bundle only
npm run build:web
```
Build artifacts are output to `release/<version>/`.

---

## 🖼️ UI Preview

> Save actual runtime screenshots to `./docs/images/` to replace the placeholder image paths below.

<table>
  <tr>
    <td align="center" width="50%">
      <img src="./docs/images/preview-chat.png" alt="Three-column main chat window" width="100%" />
      <br />
      <sub><strong>Three-Column Chat Window</strong> (1-on-1/Group chat, read receipts, color emojis & instant screenshots)</sub>
    </td>
    <td align="center" width="50%">
      <img src="./docs/images/preview-files.png" alt="High-speed file transfer and chat file manager" width="100%" />
      <br />
      <sub><strong>High-Speed File & Folder Transfer</strong> (Dedicated chat file search & auto-archiving)</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="./docs/images/preview-settings.png" alt="System settings and cross-subnet whitelist" width="100%" />
      <br />
      <sub><strong>Modern Settings Center</strong> (NIC binding, hotkeys, screen lock, subnet whitelist)</sub>
    </td>
    <td align="center" width="50%">
      <img src="./docs/images/preview-compat.png" alt="IPMsg 2425 compatibility settings and port check" width="100%" />
      <br />
      <sub><strong>Protocol Compatibility & Diagnostics</strong> (2425 port recovery, firewall check & compatibility matrix)</sub>
    </td>
  </tr>
</table>

---

## 🐛 Issue Guidelines & Disclaimer

- **Before submitting an Issue**: Please run a port & firewall check under **Settings → Compatibility** if applicable, and include your **OS & architecture** (e.g., Windows 11 x64 / UnionTech UOS arm64), **app version**, and **reproduction steps** when filing on [GitHub Issues](https://github.com/moryHub/nvv-link/issues/new) or [Gitee Issues](https://gitee.com/moryHub/nvv-link/issues/new).
- **Disclaimer**: This software is designed for legitimate internal LAN communication within organizations. Please use it in compliance with your organization's network security policies. All data flows peer-to-peer between devices on your LAN; the author operates no public relay or telemetry servers and assumes no liability for data loss caused by network environments or user misoperation.

---

## 📄 License & Copyright

This project is open-sourced under the **[GNU AGPL-3.0 License](./LICENSE)**.

- **Free for personal and enterprise use, study, and internal LAN deployment**;
- If you modify, create derivative works, distribute, or provide network services based on this project, **you must disclose the complete modified source code under AGPL-3.0 and retain the original author attribution and copyright notices**;
- For commercial closed-source licensing or enterprise customization, please contact the author separately.

> **Copyright (c) 2026 Mory `<mory88@126.com>`**

---

<div align="center">
  <h3>🌐 Official Website · MoryHub</h3>
  <p>
    Visit our official website: <a href="https://moryhub.com"><strong>https://moryhub.com</strong></a><br />
    Featuring productivity apps, online tools, technical articles, and curated resources.
  </p>
</div>

---

<div align="center">
  <h3>🧋 Support the Author & Open Source</h3>
  <p>
    Thank you for your <strong>Star ⭐</strong> and <strong>Follow</strong> — the project is actively maintained.<br />
    Author contact info is on the homepage; feel free to reach out anytime.<br />
    <strong>PRs</strong> and <strong>Issues</strong> are always welcome!<br />
    If this project helps your workflow, feel free to buy the author a cup of milk tea ~~
  </p>
  <img src="./src/assets/sponsor-qr.jpg" alt="Scan with WeChat to buy the author a cup of milk tea" width="220" />
</div>
