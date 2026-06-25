#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use sysinfo::System;
use std::net::{TcpStream, SocketAddr};
use std::time::{Duration, Instant};
use pcap::Device;
use std::thread;
use tauri::{Emitter, Window, State, Manager};
use std::sync::{Arc, Mutex};
use std::collections::HashMap;
use std::process::Command;
use etherparse::{SlicedPacket, TransportSlice};

// --- NEW IMPORT TO HIDE TERMINAL ---
#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[derive(Serialize)]
struct ProcessInfo {
    pid: u32,
    name: String,
    upload: f64,
    download: f64,
}

#[derive(Serialize)]
struct NetworkInterface {
    name: String,
    description: String,
}

#[derive(Clone, Serialize)]
struct TrafficPayload {
    upload_kbps: f64,
    download_kbps: f64,
}

#[derive(Default)]
struct ProcessBandwidth {
    upload_bytes: u64,
    download_bytes: u64,
}

struct AppState {
    traffic: Arc<Mutex<HashMap<u32, ProcessBandwidth>>>,
    last_fetch: Mutex<Instant>,
}

fn get_port_to_pid() -> HashMap<u16, u32> {
    let mut map = HashMap::new();
    
    // 1. Create the base command
    let mut cmd = Command::new("netstat");
    cmd.arg("-ano");

    // 2. Conditionally apply Windows-only flags
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    // 3. Execute the output
    if let Ok(output) = cmd.output() 
    {
        let stdout = String::from_utf8_lossy(&output.stdout);
        for line in stdout.lines() {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() >= 4 && (parts[0] == "TCP" || parts[0] == "UDP") {
                let local_addr = parts[1];
                let pid_str = *parts.last().unwrap();
                if let Some(port_str) = local_addr.split(':').last() {
                    if let (Ok(port), Ok(pid)) = (port_str.parse::<u16>(), pid_str.parse::<u32>()) {
                        map.insert(port, pid);
                    }
                }
            }
        }
    }
    map
}   

#[tauri::command]
fn get_processes(state: State<'_, AppState>) -> Vec<ProcessInfo> {
    let mut sys = System::new_all();
    sys.refresh_all();
    let mut processes = Vec::new();
    
    let mut last_fetch = state.last_fetch.lock().unwrap();
    let mut elapsed = last_fetch.elapsed().as_secs_f64();
    if elapsed < 0.1 { elapsed = 0.1; } 
    *last_fetch = Instant::now();

    let mut traffic = state.traffic.lock().unwrap();

    for (pid, process) in sys.processes() {
        let pid_u32 = pid.as_u32();
        let (up_kbps, down_kbps) = if let Some(bw) = traffic.remove(&pid_u32) {
            ((bw.upload_bytes as f64 / elapsed) / 1024.0, (bw.download_bytes as f64 / elapsed) / 1024.0)
        } else {
            (0.0, 0.0)
        };
        processes.push(ProcessInfo { pid: pid_u32, name: process.name().to_string(), upload: up_kbps, download: down_kbps });
    }
    traffic.clear(); 
    processes
}

#[tauri::command]
fn kill_process(pid: u32) -> bool {
    let mut sys = System::new_all();
    sys.refresh_processes();
    if let Some(process) = sys.process(sysinfo::Pid::from_u32(pid)) {
        return process.kill();
    }
    false
}

#[tauri::command]
fn get_latency(ip: String) -> Option<u128> {
    let address = format!("{}:53", ip); 
    let socket_addr: SocketAddr = address.parse().ok()?;
    let start = Instant::now();
    match TcpStream::connect_timeout(&socket_addr, Duration::from_millis(1000)) {
        Ok(_) => Some(start.elapsed().as_millis()),
        Err(_) => None,
    }
}

#[tauri::command]
fn get_interfaces() -> Result<Vec<NetworkInterface>, String> {
    let mut interfaces = Vec::new();
    
    // Safely attempt to load the pcap devices
    match Device::list() {
        Ok(devices) => {
            for device in devices {
                interfaces.push(NetworkInterface { 
                    name: device.name.clone(), 
                    description: device.desc.unwrap_or_else(|| "Unknown Interface".to_string()) 
                });
            }
            Ok(interfaces)
        },
        Err(_) => {
            // If it fails, it usually means Npcap is missing
            Err("NPCAP_MISSING".to_string())
        }
    }
}

#[tauri::command]
fn start_packet_sentry(window: Window, state: State<'_, AppState>, interface_name: String) {
    let traffic_state = state.traffic.clone();
    
    thread::spawn(move || {
        let device = match Device::list().unwrap().into_iter().find(|d| d.name == interface_name) {
            Some(d) => d,
            None => return,
        };

        let mut cap = match pcap::Capture::from_device(device).unwrap().promisc(true).snaplen(65535).timeout(100).open() {
            Ok(c) => c,
            Err(_) => return,
        };

        let mut global_upload: u64 = 0;
        let mut global_download: u64 = 0;
        let mut last_emit = Instant::now();
        let mut last_port_map_update = Instant::now();
        let mut port_to_pid = get_port_to_pid();

        loop {
            if last_port_map_update.elapsed() >= Duration::from_secs(2) {
                port_to_pid = get_port_to_pid();
                last_port_map_update = Instant::now();
            }

            match cap.next_packet() {
                Ok(packet) => {
                    let packet_len = packet.header.len as u64;

                    if let Ok(value) = SlicedPacket::from_ethernet(packet.data) {
                        if let Some(transport) = value.transport {
                            let (src_port, dst_port) = match transport {
                                TransportSlice::Tcp(tcp) => (tcp.source_port(), tcp.destination_port()),
                                TransportSlice::Udp(udp) => (udp.source_port(), udp.destination_port()),
                                _ => (0, 0),
                            };

                            let mut traffic = traffic_state.lock().unwrap();

                            if let Some(&pid) = port_to_pid.get(&src_port) {
                                let entry = traffic.entry(pid).or_insert(ProcessBandwidth::default());
                                entry.upload_bytes += packet_len;
                                global_upload += packet_len;
                            }

                            if let Some(&pid) = port_to_pid.get(&dst_port) {
                                let entry = traffic.entry(pid).or_insert(ProcessBandwidth::default());
                                entry.download_bytes += packet_len;
                                global_download += packet_len;
                            }
                        }
                    }
                }
                Err(pcap::Error::TimeoutExpired) => {}
                Err(_) => continue,
            }

            if last_emit.elapsed() >= Duration::from_secs(1) {
                let upload_kbps = (global_upload as f64) / 1024.0;
                let download_kbps = (global_download as f64) / 1024.0;
                
                let _ = window.emit("traffic_update", TrafficPayload { upload_kbps, download_kbps });
                
                global_upload = 0;
                global_download = 0;
                last_emit = Instant::now();
            }
        }
    });
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            app.manage(AppState { traffic: Arc::new(Mutex::new(HashMap::new())), last_fetch: Mutex::new(Instant::now()) });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![get_processes, kill_process, get_latency, get_interfaces, start_packet_sentry])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}