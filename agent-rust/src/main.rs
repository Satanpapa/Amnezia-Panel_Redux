use std::env;
use std::fs;
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::path::Path;
use std::time::{Duration, Instant};

fn read_loadavg() -> f64 {
    fs::read_to_string("/proc/loadavg")
        .ok()
        .and_then(|s| s.split_whitespace().next()?.parse::<f64>().ok())
        .unwrap_or(0.0)
}

fn read_meminfo_mb() -> (u64, u64) {
    let content = match fs::read_to_string("/proc/meminfo") {
        Ok(c) => c,
        Err(_) => return (0, 0),
    };
    let mut total_kb: u64 = 0;
    let mut avail_kb: u64 = 0;
    for line in content.lines() {
        if let Some(rest) = line.strip_prefix("MemTotal:") {
            total_kb = rest
                .split_whitespace()
                .next()
                .and_then(|v| v.parse::<u64>().ok())
                .unwrap_or(0);
        } else if let Some(rest) = line.strip_prefix("MemAvailable:") {
            avail_kb = rest
                .split_whitespace()
                .next()
                .and_then(|v| v.parse::<u64>().ok())
                .unwrap_or(0);
        }
    }
    let total_mb = total_kb / 1024;
    let used_mb = total_kb.saturating_sub(avail_kb) / 1024;
    (used_mb, total_mb)
}

fn read_uptime_sec() -> u64 {
    fs::read_to_string("/proc/uptime")
        .ok()
        .and_then(|s| s.split_whitespace().next()?.parse::<f64>().ok())
        .map(|v| v as u64)
        .unwrap_or(0)
}

fn has_kernel_module(name: &str) -> bool {
    Path::new(&format!("/sys/module/{}", name)).exists()
}

fn cmd_telemetry() {
    let load1m = read_loadavg();
    let (mem_used_mb, mem_total_mb) = read_meminfo_mb();
    let uptime_sec = read_uptime_sec();
    let awg_kmod = has_kernel_module("amneziawg");
    let wg_kmod = has_kernel_module("wireguard");

    println!(
        "{{\"engine\":\"rust-native\",\"cpuLoad1m\":{:.2},\"memoryUsedMb\":{},\"memoryTotalMb\":{},\"uptimeSeconds\":{},\"kernelModuleAwg\":{},\"kernelModuleWg\":{}}}",
        load1m, mem_used_mb, mem_total_mb, uptime_sec, awg_kmod, wg_kmod
    );
}

fn probe_tcp(host: &str, port: u16) -> (bool, f64) {
    let target = format!("{}:{}", host, port);
    let addrs: Vec<SocketAddr> = match target.to_socket_addrs() {
        Ok(iter) => iter.collect(),
        Err(_) => return (false, 0.0),
    };
    let addr = match addrs.first() {
        Some(a) => *a,
        None => return (false, 0.0),
    };

    let start = Instant::now();
    match TcpStream::connect_timeout(&addr, Duration::from_millis(2500)) {
        Ok(_) => {
            let ms = start.elapsed().as_secs_f64() * 1000.0;
            (true, ms)
        }
        Err(_) => (false, 0.0),
    }
}

fn cmd_probe(args: &[String]) {
    let host = args.get(2).map(String::as_str).unwrap_or("1.1.1.1");
    let port: u16 = args
        .get(3)
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(443);

    let (reachable, latency_ms) = probe_tcp(host, port);
    println!(
        "{{\"engine\":\"rust-native\",\"target\":\"{}\",\"port\":{},\"reachable\":{},\"latencyMs\":{:.2}}}",
        host.replace('"', ""),
        port,
        reachable,
        latency_ms
    );
}

fn cmd_bench_awg(args: &[String]) {
    let get_u64 = |idx: usize, def: u64| -> u64 {
        args.get(idx)
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(def)
    };
    let jc = get_u64(2, 6);
    let jmin = get_u64(3, 48);
    let jmax = get_u64(4, 96);
    let s1 = get_u64(5, 28);
    let s2 = get_u64(6, 64);
    let s3 = get_u64(7, 24);
    let s4 = get_u64(8, 16);
    let cps_packets = get_u64(9, 2);

    let avg_junk = (jmin + jmax) / 2;
    let junk_bytes = jc * avg_junk;
    let cps_bytes = cps_packets * 64;
    let padding_bytes = s1 + s2 + s3;
    let total_handshake_overhead = junk_bytes + cps_bytes + padding_bytes;
    let estimated_latency_ms = 0.45 + (jc as f64 * 0.35) + (s4 as f64 * 0.02);

    println!(
        "{{\"engine\":\"rust-native\",\"handshakeOverheadBytes\":{},\"transportPaddingBytes\":{},\"estimatedExtraMs\":{:.2}}}",
        total_handshake_overhead, s4, estimated_latency_ms
    );
}

fn main() {
    let args: Vec<String> = env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("telemetry") => cmd_telemetry(),
        Some("probe") => cmd_probe(&args),
        Some("bench-awg") => cmd_bench_awg(&args),
        _ => {
            eprintln!("Usage: amnezia-agent <telemetry|probe <host> <port>|bench-awg ...>");
            std::process::exit(1);
        }
    }
}
