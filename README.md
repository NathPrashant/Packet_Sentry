# Packet Sentry

A cross-platform desktop application for real-time network traffic monitoring and process-level bandwidth analysis. Built with Tauri 2, React, TypeScript, and Rust.

---

## Overview

Packet Sentry provides a live view of your machine's network activity through two primary interfaces:

- **Network Graph** — Captures raw packets on a selected network interface and plots upload/download throughput in real time. Lists all active system processes with their per-process bandwidth usage and exposes a kill action for any process directly from the UI.
- **Server Latency** — Continuously pings Cloudflare DNS (1.1.1.1) and Google DNS (8.8.8.8) and renders rolling latency charts to give a quick baseline for network health.

The backend is written in Rust and uses `pcap` for packet capture, `etherparse` for protocol parsing, and `sysinfo` for process enumeration. The frontend is a React/TypeScript application served inside a Tauri webview.

---

## Pre-built Binaries

Pre-built installers for Windows and Linux are available on the [releases page](https://github.com/NathPrashant/Packet_Sentry/releases/tag/v0.1.0). See [RELEASE.md](./RELEASE.md) for installation instructions, checksums, and known limitations for each package.

| Version | Platform | Packages Available |
|---|---|---|
| v0.1.0 | Windows x64 | `.exe` (NSIS), `.msi` |
| v0.1.0 | Linux x86\_64 | `.deb`, `.rpm` |

If you prefer to build from source, continue with the prerequisites and installation steps below.

---

## Prerequisites

### Common (Both Platforms)

| Requirement | Version | Notes |
|---|---|---|
| Node.js | 18 or later | Required for the frontend build toolchain |
| Rust | Stable (1.77+) | Install via [rustup](https://rustup.rs) |
| Tauri CLI | v2 | Installed automatically via `npm install` |

### Linux

Install the system-level packet capture library and Tauri's native dependencies:

**Debian / Ubuntu**
```bash
sudo apt update
sudo apt install -y libpcap-dev libwebkit2gtk-4.1-dev build-essential \
  curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev \
  librsvg2-dev
```

**Fedora / RHEL**
```bash
sudo dnf install libpcap-devel webkit2gtk4.1-devel openssl-devel \
  libappindicator-gtk3-devel librsvg2-devel
```

**Arch Linux**
```bash
sudo pacman -S libpcap webkit2gtk base-devel openssl
```

Because raw packet capture requires elevated privileges, you must either run the application with `sudo` or grant the binary the necessary capability:

```bash
# After building, grant cap_net_raw to the binary (run once)
sudo setcap cap_net_raw,cap_net_admin=eip ./target/release/packet-sentry
```

### Windows

Packet capture on Windows depends on the **Npcap** driver. The application will display an error and refuse to list interfaces if Npcap is not installed.

1. Download the **Npcap installer** from [https://npcap.com](https://npcap.com).
2. During installation, check **"Install Npcap in WinPcap API-compatible Mode"**.
3. Restart the application after installation.

> **Note:** The free personal-use version of Npcap is sufficient. You do not need the commercial SDK.

Additionally, ensure you have the **Microsoft C++ Build Tools** installed (available via [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/)), as the Rust toolchain on Windows requires the MSVC linker.

---

## Installation

Clone the repository and install Node dependencies:

```bash
git clone https://github.com/NathPrashant/Packet_Sentry.git
cd Packet_Sentry
npm install
```

This installs the Tauri CLI and all frontend dependencies defined in `package.json`.

---

## Running in Development

```bash
npm run tauri dev
```

This command runs the Vite dev server for the frontend and launches the Tauri application window pointed at `http://localhost:1420`. Changes to the frontend are hot-reloaded; changes to Rust source require a recompile (handled automatically by Tauri).

On **Linux**, if you have not granted `cap_net_raw` to the binary, you will need to prefix the command with `sudo` or run it inside a privileged shell to allow packet capture.

On **Windows**, ensure Npcap is installed and that you launch the application with administrator privileges if interface enumeration fails.

---

## Building for Production

```bash
npm run tauri build
```

Tauri compiles the Rust backend with release optimizations (`opt-level = "z"`, LTO enabled, symbols stripped) and bundles the frontend into a self-contained installer appropriate for your platform.

Output artifacts are written to `src-tauri/target/release/bundle/`:

| Platform | Output |
|---|---|
| Windows | `.msi` installer and `.exe` |
| Linux | `.deb`, `.rpm`, and `.AppImage` |
| macOS | `.dmg` and `.app` |

---

## Usage

1. Launch the application.
2. On the **Network Graph** screen, select a network interface from the dropdown.
3. Click **Start Sentry** to begin packet capture. The area chart will populate with live upload and download throughput in KB/s.
4. The **Active Processes** table below lists all running processes. Click any column header to sort. Click **Kill** to terminate a process by PID.
5. Switch to the **Server Latency** screen to view a rolling line chart of round-trip ping times to 1.1.1.1 and 8.8.8.8. This updates every second regardless of whether sniffing is active.
6. Click **Stop Sniffing** to pause traffic capture. You can then select a different interface and restart.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Application framework | [Tauri 2](https://tauri.app) |
| Frontend | React 19, TypeScript, Vite |
| Charts | Recharts |
| Backend | Rust (stable) |
| Packet capture | [pcap](https://crates.io/crates/pcap) |
| Packet parsing | [etherparse](https://crates.io/crates/etherparse) |
| Process enumeration | [sysinfo](https://crates.io/crates/sysinfo) |

---

## Project Structure

```
Packet_Sentry/
├── src/                    # React/TypeScript frontend
│   ├── App.tsx             # Main application component
│   └── main.tsx            # Vite entry point
├── src-tauri/              # Rust backend
│   ├── src/
│   │   ├── lib.rs          # Tauri commands (packet capture, process info, latency)
│   │   └── main.rs         # Application entry point
│   ├── Cargo.toml          # Rust dependencies
│   └── tauri.conf.json     # Tauri configuration
├── public/                 # Static assets
├── package.json            # Node dependencies and scripts
└── vite.config.ts          # Vite build configuration
```

---

## Troubleshooting

**Interfaces list is empty on Windows**
Npcap is not installed or not running. Install it from [https://npcap.com](https://npcap.com) with WinPcap compatibility mode enabled, then restart the application.

**Permission denied on Linux**
The process does not have access to raw sockets. Either run with `sudo`, or grant the binary the `cap_net_raw` capability as described in the prerequisites section.

**Traffic graph shows no data after clicking Start Sentry**
Confirm that the selected interface is the one carrying active traffic. On machines with multiple adapters (Ethernet, Wi-Fi, VPN tunnels), you may need to switch interfaces.

**Build fails with linker errors on Windows**
Ensure the MSVC toolchain is active. Run `rustup default stable-x86_64-pc-windows-msvc` and verify that Microsoft C++ Build Tools are installed.
