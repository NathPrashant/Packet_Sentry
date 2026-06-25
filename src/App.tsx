import { useState, useEffect, useMemo } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, Area, AreaChart
} from "recharts";

interface ProcessInfo { pid: number; name: string; upload: number; download: number; count?: number; }
interface LatencyData { time: string; cloudflare: number; google: number; }
interface TrafficData { time: string; upload: number; download: number; }
interface NetworkInterface { name: string; description: string; }

type AppScreen = "network" | "system";
type SortKey = keyof ProcessInfo | null;

function App() {
  const [activeScreen, setActiveScreen] = useState<AppScreen>("network");
  const [processes, setProcesses] = useState<ProcessInfo[]>([]);
  const [latencyData, setLatencyData] = useState<LatencyData[]>([]);
  const [trafficData, setTrafficData] = useState<TrafficData[]>([]);
  const [interfaces, setInterfaces] = useState<NetworkInterface[]>([]);
  const [selectedInterface, setSelectedInterface] = useState<string>("");
  const [isSniffing, setIsSniffing] = useState<boolean>(false);
  const [sortConfig, setSortConfig] = useState<{ key: SortKey; direction: "asc" | "desc" }>({ key: "name", direction: "asc" });

  const fetchProcesses = async () => {
    try { 
      const rawProcesses = await invoke<ProcessInfo[]>("get_processes"); 
      
      // Aggregate processes with the same name
      const aggregatedMap = new Map<string, ProcessInfo>();
      
      rawProcesses.forEach(proc => {
        if (aggregatedMap.has(proc.name)) {
          const existing = aggregatedMap.get(proc.name)!;
          existing.upload += proc.upload;
          existing.download += proc.download;
          existing.count = (existing.count || 1) + 1;
        } else {
          aggregatedMap.set(proc.name, { ...proc, count: 1 });
        }
      });
      
      setProcesses(Array.from(aggregatedMap.values()));
    } 
    catch (error) { console.error(error); }
  };

  const handleKill = async (pid: number) => {
    if (!window.confirm(`Are you sure you want to kill PID ${pid}? If this is an aggregated process, it will only kill the main instance.`)) return;
    try { if (await invoke<boolean>("kill_process", { pid })) fetchProcesses(); } 
    catch (error) { console.error(error); }
  };

  const handleSort = (key: SortKey) => {
    let direction: "asc" | "desc" = "desc";
    if (sortConfig.key === key && sortConfig.direction === "desc") direction = "asc";
    setSortConfig({ key, direction });
  };

  const sortedProcesses = useMemo(() => {
    let sortableItems = [...processes];
    if (sortConfig.key !== null) {
      sortableItems.sort((a, b) => {
        // Cast values to 'any' to bypass strict TS mixed-type comparison
        const aVal = a[sortConfig.key!] as any;
        const bVal = b[sortConfig.key!] as any;

        if (aVal < bVal) return sortConfig.direction === "asc" ? -1 : 1;
        if (aVal > bVal) return sortConfig.direction === "asc" ? 1 : -1;
        return 0;
      });
    }
    return sortableItems;
  }, [processes, sortConfig]);

  const getSortIndicator = (key: SortKey) => {
    if (sortConfig.key !== key) return "";
    return sortConfig.direction === "asc" ? " ^" : " v";
  };

  const fetchLatencies = async () => {
    const timeStr = new Date().toLocaleTimeString([], { hour12: false, minute: '2-digit', second: '2-digit' });
    try {
      const [cfLatency, googLatency] = await Promise.all([
        invoke<number | null>("get_latency", { ip: "1.1.1.1" }),
        invoke<number | null>("get_latency", { ip: "8.8.8.8" })
      ]);
      setLatencyData((prev) => {
        const next = [...prev, { time: timeStr, cloudflare: cfLatency || 0, google: googLatency || 0 }];
        return next.length > 20 ? next.slice(next.length - 20) : next;
      });
    } catch (error) {}
  };

  const fetchInterfaces = async () => {
    try {
      const data = await invoke<NetworkInterface[]>("get_interfaces");
      setInterfaces(data);
      if (data.length > 0) setSelectedInterface(data[0].name); 
    } catch (error) {
      if (error === "NPCAP_MISSING") {
        alert("CRITICAL: Npcap driver not found!\n\nPacket Sentry requires Npcap to monitor network traffic on Windows. Please download and install the free version from https://npcap.com, then restart this application.");
      } else {
        console.error("Failed to fetch interfaces:", error);
      }
    }
  };

  const handleToggleSniffing = async () => {
    if (isSniffing) {
      // Just flip the state to stop UI updates. A full backend thread kill requires complex IPC, 
      // but flipping this allows the user to re-select interfaces.
      setIsSniffing(false);
      return;
    }

    if (!selectedInterface) return;
    setIsSniffing(true);
    try { await invoke("start_packet_sentry", { interfaceName: selectedInterface }); } 
    catch (error) { setIsSniffing(false); }
  };

  useEffect(() => {
    fetchProcesses();
    fetchLatencies();
    fetchInterfaces();

    const processInterval = setInterval(fetchProcesses, 5000);
    const latencyInterval = setInterval(fetchLatencies, 1000);

    let unlisten: () => void;
    const setupTrafficListener = async () => {
      unlisten = await listen<{ upload_kbps: number, download_kbps: number }>("traffic_update", (event) => {
        // Only update graph if sniffing is active
        if (isSniffing) {
            const timeStr = new Date().toLocaleTimeString([], { hour12: false, minute: '2-digit', second: '2-digit' });
            setTrafficData((prev) => {
            const next = [...prev, { 
                time: timeStr, 
                upload: Math.round(event.payload.upload_kbps), 
                download: Math.round(event.payload.download_kbps) 
            }];
            return next.length > 20 ? next.slice(next.length - 20) : next;
            });
        }
      });
    };
    setupTrafficListener();

    return () => {
      clearInterval(processInterval);
      clearInterval(latencyInterval);
      if (unlisten) unlisten();
    };
  }, [isSniffing]); // Re-run listener setup when sniffing state changes

  const navButtonStyle = (screen: AppScreen) => ({
    padding: "10px 20px", cursor: "pointer", fontWeight: "bold", marginRight: "5px",
    backgroundColor: activeScreen === screen ? "#333" : "#f0f0f0",
    color: activeScreen === screen ? "white" : "black",
    border: "1px solid #ccc", borderBottom: activeScreen === screen ? "none" : "1px solid #ccc",
    borderRadius: "4px 4px 0 0",
  });

  const headerStyle = { 
    padding: "10px", cursor: "pointer", userSelect: "none" as const 
  };

  return (
    <div style={{ padding: "20px", fontFamily: "sans-serif", maxWidth: "1000px", margin: "0 auto" }}>
      
      <div style={{ display: "flex", borderBottom: "2px solid #333", marginBottom: "20px" }}>
        <button style={navButtonStyle("network")} onClick={() => setActiveScreen("network")}>Network Graph</button>
        <button style={navButtonStyle("system")} onClick={() => setActiveScreen("system")}>Server Latency</button>
      </div>

      {activeScreen === "network" && (
        <div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <h2>Packet Sentry Engine</h2>
            <button onClick={handleToggleSniffing} 
              style={{ 
                  padding: "10px 20px", 
                  backgroundColor: isSniffing ? "#F44336" : "#4CAF50", // Red when active, Green when stopped
                  color: "white", border: "none", borderRadius: "4px", cursor: "pointer", fontWeight: "bold" 
               }}>
              {isSniffing ? "Stop Sniffing" : "Start Sentry"}
            </button>
          </div>
          
          <div style={{ marginBottom: "20px", display: "flex", alignItems: "center", gap: "10px", padding: "15px", backgroundColor: "#f9f9f9", border: "1px solid #ddd", borderRadius: "5px" }}>
            <label htmlFor="interface-select"><strong>Monitor Interface:</strong></label>
            <select id="interface-select" value={selectedInterface} onChange={(e) => setSelectedInterface(e.target.value)} disabled={isSniffing}
              style={{ padding: "8px", width: "100%", maxWidth: "600px", border: "1px solid #ccc", borderRadius: "4px" }}>
              {interfaces.map((iface) => (<option key={iface.name} value={iface.name}>{iface.description} ({iface.name})</option>))}
            </select>
          </div>

          <div style={{ width: "100%", height: "250px", backgroundColor: "#1e1e1e", padding: "20px", borderRadius: "8px", boxSizing: "border-box" }}>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={trafficData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#444" />
                <XAxis dataKey="time" stroke="#ccc" />
                <YAxis stroke="#ccc" />
                <Tooltip contentStyle={{ backgroundColor: "#333", border: "none", color: "#fff" }} />
                <Legend />
                <Area type="step" dataKey="download" name="Download (KB/s)" stroke="#29B6F6" fill="#29B6F6" fillOpacity={0.4} isAnimationActive={false} />
                <Area type="step" dataKey="upload" name="Upload (KB/s)" stroke="#00E676" fill="#00E676" fillOpacity={0.4} isAnimationActive={false} />
              </AreaChart>
            </ResponsiveContainer>
          </div>

          <div style={{ marginTop: "40px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h2>Active Processes</h2>
              <button onClick={fetchProcesses} style={{ padding: "8px 16px", cursor: "pointer" }}>Refresh Now</button>
            </div>

            <div style={{ border: "1px solid #ccc", marginTop: "10px" }}>
              <table style={{ width: "100%", textAlign: "left", borderCollapse: "collapse" }}>
                <thead style={{ position: "sticky", top: 0, backgroundColor: "#333", color: "white" }}>
                  <tr>
                    <th onClick={() => handleSort("pid")} style={headerStyle}>PID{getSortIndicator("pid")}</th>
                    <th onClick={() => handleSort("name")} style={headerStyle}>Name{getSortIndicator("name")}</th>
                    <th onClick={() => handleSort("upload")} style={headerStyle}>Upload (KB/s){getSortIndicator("upload")}</th>
                    <th onClick={() => handleSort("download")} style={headerStyle}>Download (KB/s){getSortIndicator("download")}</th>
                    <th style={{ padding: "10px", userSelect: "none" }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedProcesses.map((proc) => (
                    <tr key={proc.pid} style={{ borderBottom: "1px solid #eee" }}>
                      <td style={{ padding: "10px" }}>{proc.pid}</td>
                      <td style={{ padding: "10px" }}>
                          <strong>{proc.name}</strong> 
                          {proc.count && proc.count > 1 && <span style={{ color: "#888", marginLeft: "5px" }}>({proc.count})</span>}
                      </td>
                      <td style={{ padding: "10px", color: "#00E676" }}>{proc.upload.toFixed(1)}</td>
                      <td style={{ padding: "10px", color: "#29B6F6" }}>{proc.download.toFixed(1)}</td>
                      <td style={{ padding: "10px" }}>
                        <button onClick={() => handleKill(proc.pid)} style={{ color: "red", cursor: "pointer", border: "none", background: "none", fontWeight: "bold" }}>Kill</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {activeScreen === "system" && (
        <div>
          <div style={{ marginBottom: "40px" }}>
            <h2>Network Baseline Latency (ms)</h2>
            <div style={{ width: "100%", height: "250px", backgroundColor: "#1e1e1e", padding: "20px", borderRadius: "8px", boxSizing: "border-box" }}>
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={latencyData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#444" />
                  <XAxis dataKey="time" stroke="#ccc" />
                  <YAxis stroke="#ccc" />
                  <Tooltip contentStyle={{ backgroundColor: "#333", border: "none", color: "#fff" }} />
                  <Legend />
                  <Line type="monotone" dataKey="cloudflare" name="1.1.1.1 (Cloudflare)" stroke="#f6821f" strokeWidth={2} isAnimationActive={false} />
                  <Line type="monotone" dataKey="google" name="8.8.8.8 (Google)" stroke="#4285F4" strokeWidth={2} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;