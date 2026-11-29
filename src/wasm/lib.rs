use std::alloc::{alloc, dealloc, Layout};
use std::cell::RefCell;
use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap};
use std::slice;
use std::str;

thread_local! {
    static OUTPUT_BUF: RefCell<Vec<u8>> = RefCell::new(Vec::new());
}

fn set_output(s: String) -> i32 {
    let bytes = s.into_bytes();
    let len = bytes.len() as i32;
    OUTPUT_BUF.with(|buf| {
        *buf.borrow_mut() = bytes;
    });
    len
}

#[no_mangle]
pub extern "C" fn wasm_alloc(size: usize) -> *mut u8 {
    if size == 0 {
        return std::ptr::null_mut();
    }
    let layout = match Layout::from_size_align(size, 1) {
        Ok(l) => l,
        Err(_) => return std::ptr::null_mut(),
    };
    unsafe { alloc(layout) }
}

#[no_mangle]
pub extern "C" fn wasm_free(ptr: *mut u8, size: usize) {
    if ptr.is_null() || size == 0 {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(size, 1) {
        unsafe { dealloc(ptr, layout) };
    }
}

#[no_mangle]
pub extern "C" fn last_output_ptr() -> *const u8 {
    OUTPUT_BUF.with(|buf| buf.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn last_output_len() -> usize {
    OUTPUT_BUF.with(|buf| buf.borrow().len())
}

fn json_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 8);
    for ch in input.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out
}

#[inline]
fn is_ip_like(token: &str) -> bool {
    !token.is_empty()
        && (token.contains('.') || token.contains(':'))
        && token
            .bytes()
            .all(|b| b.is_ascii_hexdigit() || b == b'.' || b == b':')
}

struct ParsedLogLine<'a> {
    peer: &'a str,
    dst_ip: &'a str,
    rx: u64,
    tx: u64,
    rtt: f64,
}

/// Zero-copy line parser supporting:
/// 1) CSV6: `ts,peer,dst_ip,rx,tx,rtt`
/// 2) CSV5: `ts,peer,rx,tx,rtt`
/// 3) Key-Value: `ts=... peer=... dst=... rx=... tx=... rtt=...`
fn parse_log_line<'a>(line: &'a str) -> Option<ParsedLogLine<'a>> {
    if line.contains('=') && !line.contains(',') {
        let mut peer = "";
        let mut dst_ip = "0.0.0.0";
        let mut rx: Option<u64> = None;
        let mut tx: Option<u64> = None;
        let mut rtt = 0.0;

        for field in line.split_whitespace() {
            if let Some((k, v)) = field.split_once('=') {
                match k {
                    "peer" | "client" => peer = v,
                    "dst" | "dst_ip" | "dest" => dst_ip = v,
                    "rx" => rx = v.parse::<u64>().ok(),
                    "tx" => tx = v.parse::<u64>().ok(),
                    "rtt" | "rtt_ms" => rtt = v.parse::<f64>().unwrap_or(0.0),
                    _ => {}
                }
            }
        }
        if peer.is_empty() {
            return None;
        }
        return Some(ParsedLogLine {
            peer,
            dst_ip,
            rx: rx?,
            tx: tx?,
            rtt,
        });
    }

    let mut parts = line.split(',');
    let _ts = parts.next()?.trim();
    let peer = parts.next()?.trim();
    if peer.is_empty() {
        return None;
    }

    let third = parts.next()?.trim();
    if is_ip_like(third) {
        let rx = parts.next()?.trim().parse::<u64>().ok()?;
        let tx = parts.next()?.trim().parse::<u64>().ok()?;
        let rtt = parts
            .next()
            .and_then(|v| v.trim().parse::<f64>().ok())
            .unwrap_or(0.0);
        Some(ParsedLogLine {
            peer,
            dst_ip: third,
            rx,
            tx,
            rtt,
        })
    } else {
        let rx = third.parse::<u64>().ok()?;
        let tx = parts.next()?.trim().parse::<u64>().ok()?;
        let rtt = parts
            .next()
            .and_then(|v| v.trim().parse::<f64>().ok())
            .unwrap_or(0.0);
        Some(ParsedLogLine {
            peer,
            dst_ip: "-",
            rx,
            tx,
            rtt,
        })
    }
}

/// Core zero-copy traffic log aggregator using:
/// - `HashMap<&str, u64>` for O(1) peer byte accumulation without heap string cloning per line
/// - `HashMap<&str, (u64, u64)>` for O(1) destination IP `(bytes, hits)` aggregation
/// - Min-heap `BinaryHeap<Reverse<(u64, u64, &str)>>` to extract Top-5 destination IPs in O(M log 5)
/// - `select_nth_unstable_by` for O(N) P95 RTT calculation
fn summarize_logs_internal(ptr: *const u8, len: usize) -> i32 {
    if ptr.is_null() || len == 0 {
        return set_output(
            "{\"totalRecords\":0,\"validRecords\":0,\"totalRxBytes\":0,\"totalTxBytes\":0,\"totalBytes\":0,\"avgRttMs\":0,\"p95RttMs\":0,\"anomalies\":0,\"topPeer\":\"-\",\"topPeerBytes\":0,\"topDestinations\":[]}".to_string(),
        );
    }

    let raw_bytes = unsafe { slice::from_raw_parts(ptr, len) };
    let text = match str::from_utf8(raw_bytes) {
        Ok(t) => t,
        Err(_) => return set_output("{\"error\":\"Invalid UTF-8 log payload\"}".to_string()),
    };

    let mut total_records: u64 = 0;
    let mut valid_records: u64 = 0;
    let mut total_rx: u64 = 0;
    let mut total_tx: u64 = 0;
    let mut rtt_sum: f64 = 0.0;
    let mut anomalies: u64 = 0;

    let mut rtts: Vec<f64> = Vec::with_capacity(1024);
    let mut peer_totals: HashMap<&str, u64> = HashMap::with_capacity(64);
    let mut dst_totals: HashMap<&str, (u64, u64)> = HashMap::with_capacity(128);

    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        total_records += 1;

        let parsed = match parse_log_line(trimmed) {
            Some(p) => p,
            None => continue,
        };

        valid_records += 1;
        total_rx = total_rx.saturating_add(parsed.rx);
        total_tx = total_tx.saturating_add(parsed.tx);
        rtt_sum += parsed.rtt;
        if parsed.rtt > 0.0 {
            rtts.push(parsed.rtt);
        }
        if parsed.rtt > 220.0 || parsed.rx == 0 {
            anomalies += 1;
        }

        let combined = parsed.rx.saturating_add(parsed.tx);
        *peer_totals.entry(parsed.peer).or_insert(0) += combined;

        if parsed.dst_ip != "-" {
            let entry = dst_totals.entry(parsed.dst_ip).or_insert((0, 0));
            entry.0 = entry.0.saturating_add(combined);
            entry.1 = entry.1.saturating_add(1);
        }
    }

    let p95_rtt = if rtts.is_empty() {
        0.0
    } else {
        let idx = (((rtts.len() as f64) * 0.95).floor() as usize).min(rtts.len() - 1);
        let (_, nth, _) = rtts.select_nth_unstable_by(idx, |a, b| {
            a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal)
        });
        *nth
    };

    let avg_rtt = if valid_records > 0 {
        rtt_sum / (valid_records as f64)
    } else {
        0.0
    };

    let (top_peer, top_peer_bytes) = peer_totals
        .into_iter()
        .max_by_key(|(_, bytes)| *bytes)
        .unwrap_or(("-", 0));

    // Bounded min-heap of size K=5 for Top Destination IPs
    const TOP_K: usize = 5;
    let mut top_heap: BinaryHeap<Reverse<(u64, u64, &str)>> = BinaryHeap::with_capacity(TOP_K + 1);
    for (ip, (bytes, hits)) in dst_totals {
        if top_heap.len() < TOP_K {
            top_heap.push(Reverse((bytes, hits, ip)));
        } else if let Some(&Reverse((min_bytes, _, _))) = top_heap.peek() {
            if bytes > min_bytes {
                top_heap.pop();
                top_heap.push(Reverse((bytes, hits, ip)));
            }
        }
    }

    let mut top_dsts: Vec<(u64, u64, &str)> = top_heap.into_iter().map(|Reverse(x)| x).collect();
    top_dsts.sort_unstable_by(|a, b| b.0.cmp(&a.0));

    let top_dsts_json: Vec<String> = top_dsts
        .into_iter()
        .map(|(bytes, hits, ip)| {
            format!(
                "{{\"ip\":\"{}\",\"bytes\":{},\"hits\":{}}}",
                json_escape(ip),
                bytes,
                hits
            )
        })
        .collect();

    let total_bytes = total_rx.saturating_add(total_tx);

    set_output(format!(
        "{{\"totalRecords\":{},\"validRecords\":{},\"totalRxBytes\":{},\"totalTxBytes\":{},\"totalBytes\":{},\"avgRttMs\":{:.2},\"p95RttMs\":{:.2},\"anomalies\":{},\"topPeer\":\"{}\",\"topPeerBytes\":{},\"topDestinations\":[{}]}}",
        total_records,
        valid_records,
        total_rx,
        total_tx,
        total_bytes,
        avg_rtt,
        p95_rtt,
        anomalies,
        json_escape(top_peer),
        top_peer_bytes,
        top_dsts_json.join(",")
    ))
}

/// Primary exported function for summarizing raw VPN traffic logs.
#[no_mangle]
pub extern "C" fn summarize_vpn_traffic(ptr: *const u8, len: usize) -> i32 {
    summarize_logs_internal(ptr, len)
}

/// Backwards-compatible alias called by the Web Worker / JS WASM bridge.
#[no_mangle]
pub extern "C" fn aggregate_traffic_logs(ptr: *const u8, len: usize) -> i32 {
    summarize_logs_internal(ptr, len)
}

fn parse_header_range(val: &str) -> Option<(u32, u32)> {
    let t = val.trim();
    if t.is_empty() {
        return None;
    }
    if let Ok(n) = t.parse::<u32>() {
        if n >= 5 && n <= 2_147_483_647 {
            return Some((n, n));
        }
        return None;
    }
    if let Some((a, b)) = t.split_once('-') {
        if let (Ok(min), Ok(max)) = (a.trim().parse::<u32>(), b.trim().parse::<u32>()) {
            if min >= 5 && max <= 2_147_483_647 && min < max {
                return Some((min, max));
            }
        }
    }
    None
}

fn sanitize_cps(val: &str) -> (String, bool) {
    let cleaned: String = val.chars().filter(|c| !c.is_control()).collect();
    let trimmed = cleaned.trim().to_string();
    if trimmed.is_empty() {
        return (trimmed, true);
    }
    if trimmed.len() > 512 {
        return (trimmed, false);
    }
    let mut rest = trimmed.as_str();
    while !rest.is_empty() {
        rest = rest.trim_start();
        if rest.is_empty() {
            break;
        }
        if !rest.starts_with('<') {
            return (trimmed, false);
        }
        let end = match rest.find('>') {
            Some(idx) => idx,
            None => return (trimmed, false),
        };
        let tag = &rest[1..end];
        let valid_tag = tag == "t"
            || tag == "c"
            || tag
                .strip_prefix("b 0x")
                .map(|hex| !hex.is_empty() && hex.chars().all(|c| c.is_ascii_hexdigit()))
                .unwrap_or(false)
            || tag
                .strip_prefix("r ")
                .and_then(|n| n.parse::<u16>().ok())
                .is_some()
            || tag
                .strip_prefix("rc ")
                .and_then(|n| n.parse::<u16>().ok())
                .is_some()
            || tag
                .strip_prefix("rd ")
                .and_then(|n| n.parse::<u16>().ok())
                .is_some();
        if !valid_tag {
            return (trimmed, false);
        }
        rest = &rest[end + 1..];
    }
    (trimmed, true)
}

fn sanitize_allowed_ips(raw: &str) -> (String, bool) {
    let mut cidrs = Vec::new();
    let mut all_valid = true;
    for part in raw.split(&[',', ';', '\n'][..]) {
        let token: String = part
            .chars()
            .filter(|c| !c.is_control() && !c.is_whitespace())
            .collect();
        if token.is_empty() {
            continue;
        }
        let ok = if let Some((ip, prefix)) = token.split_once('/') {
            let p_ok = prefix.parse::<u8>().map(|p| p <= 128).unwrap_or(false);
            let ip_ok = !ip.is_empty()
                && ip
                    .chars()
                    .all(|c| c.is_ascii_hexdigit() || c == '.' || c == ':');
            p_ok && ip_ok
        } else {
            false
        };
        if !ok {
            all_valid = false;
        }
        cidrs.push(token);
    }
    if cidrs.is_empty() {
        return ("0.0.0.0/0, ::/0".to_string(), false);
    }
    (cidrs.join(", "), all_valid)
}

/// Sanitizes and validates Amnezia protocol configuration payload passed as `key=value` lines.
#[no_mangle]
pub extern "C" fn sanitize_protocol_config(ptr: *const u8, len: usize) -> i32 {
    if ptr.is_null() || len == 0 {
        return set_output("{\"valid\":false,\"errors\":[\"Empty config payload\"]}".to_string());
    }
    let raw_bytes = unsafe { slice::from_raw_parts(ptr, len) };
    let text = match str::from_utf8(raw_bytes) {
        Ok(t) => t,
        Err(_) => {
            return set_output("{\"valid\":false,\"errors\":[\"Invalid UTF-8\"]}".to_string())
        }
    };

    let mut port: i64 = 41820;
    let mut mtu: i64 = 1380;
    let mut jc: i64 = 6;
    let mut jmin: i64 = 48;
    let mut jmax: i64 = 96;
    let mut s1: i64 = 28;
    let mut s2: i64 = 64;
    let mut s3: i64 = 24;
    let mut s4: i64 = 16;
    let mut h1 = "104829100-104861900".to_string();
    let mut h2 = "312904100-312949200".to_string();
    let mut h3 = "648201500-648249100".to_string();
    let mut h4 = "918273400-918312900".to_string();
    let mut allowed_ips = "0.0.0.0/0, ::/0".to_string();
    let mut cps_list = [
        String::new(),
        String::new(),
        String::new(),
        String::new(),
        String::new(),
    ];
    let mut is_awg = true;

    for line in text.lines() {
        if let Some((k, v)) = line.split_once('=') {
            let key = k.trim();
            let val = v.trim();
            match key {
                "type" => is_awg = val == "amnezia-awg",
                "port" => port = val.parse().unwrap_or(port),
                "mtu" => mtu = val.parse().unwrap_or(mtu),
                "Jc" => jc = val.parse().unwrap_or(jc),
                "Jmin" => jmin = val.parse().unwrap_or(jmin),
                "Jmax" => jmax = val.parse().unwrap_or(jmax),
                "S1" => s1 = val.parse().unwrap_or(s1),
                "S2" => s2 = val.parse().unwrap_or(s2),
                "S3" => s3 = val.parse().unwrap_or(s3),
                "S4" => s4 = val.parse().unwrap_or(s4),
                "H1" => h1 = val.chars().filter(|c| !c.is_control()).collect(),
                "H2" => h2 = val.chars().filter(|c| !c.is_control()).collect(),
                "H3" => h3 = val.chars().filter(|c| !c.is_control()).collect(),
                "H4" => h4 = val.chars().filter(|c| !c.is_control()).collect(),
                "I1" => cps_list[0] = val.to_string(),
                "I2" => cps_list[1] = val.to_string(),
                "I3" => cps_list[2] = val.to_string(),
                "I4" => cps_list[3] = val.to_string(),
                "I5" => cps_list[4] = val.to_string(),
                "allowedIps" => allowed_ips = val.to_string(),
                _ => {}
            }
        }
    }

    let mut errors: Vec<String> = Vec::new();
    if !(1..=65535).contains(&port) {
        errors.push("Port must be between 1 and 65535.".to_string());
    }
    if !(1200..=1500).contains(&mtu) {
        errors.push("MTU must be between 1200 and 1500.".to_string());
    }

    let (sanitized_ips, ips_ok) = sanitize_allowed_ips(&allowed_ips);
    if !ips_ok {
        errors.push("AllowedIPs contains invalid CIDR entries.".to_string());
    }

    let mut active_cps = 0u64;
    if is_awg {
        if !(0..=128).contains(&jc) {
            errors.push("Jc must be between 0 and 128.".to_string());
        }
        if jmin < 0 || jmax > 1280 || jmin > jmax {
            errors.push("Jmin/Jmax must satisfy 0 <= Jmin <= Jmax <= 1280.".to_string());
        }
        if !(0..=1132).contains(&s1) || !(0..=1188).contains(&s2) {
            errors.push("S1/S2 padding values are out of range.".to_string());
        }
        if s1 + 56 == s2 {
            errors.push("AmneziaWG invariant violated: S1 + 56 must not equal S2.".to_string());
        }
        if !(0..=32).contains(&s4) {
            errors.push("S4 transport padding must be between 0 and 32 bytes.".to_string());
        }
        let headers = [&h1, &h2, &h3, &h4];
        let mut ranges: Vec<(u32, u32)> = Vec::with_capacity(4);
        let mut overlap = false;
        for h in headers {
            match parse_header_range(h) {
                Some(r) => {
                    if ranges.iter().any(|&(a, b)| r.0 <= b && a <= r.1) {
                        overlap = true;
                    }
                    ranges.push(r);
                }
                None => {
                    errors.push(format!("Invalid magic header '{}'.", json_escape(h)));
                }
            }
        }
        if overlap {
            errors.push("Magic headers H1-H4 values and ranges must not overlap.".to_string());
        }
        for (idx, raw_cps) in cps_list.iter().enumerate() {
            let (clean, ok) = sanitize_cps(raw_cps);
            if !ok {
                errors.push(format!("Invalid CPS syntax in I{}.", idx + 1));
            }
            if !clean.is_empty() {
                active_cps += 1;
            }
        }
    }

    let overhead_bytes = if is_awg {
        (jc.max(0) as u64) * (((jmin.max(0) + jmax.max(0)) / 2) as u64)
            + active_cps * 64
            + (s1.max(0) + s2.max(0) + s3.max(0)) as u64
    } else {
        0
    };

    let resistance = if !is_awg {
        "standard"
    } else if active_cps >= 2 && jc >= 6 && s4 > 0 {
        "maximum"
    } else if jc >= 3 && (active_cps >= 1 || s1 > 0) {
        "high"
    } else {
        "standard"
    };

    let errors_json: Vec<String> = errors
        .iter()
        .map(|e| format!("\"{}\"", json_escape(e)))
        .collect();

    set_output(format!(
        "{{\"valid\":{},\"errors\":[{}],\"sanitizedAllowedIps\":\"{}\",\"overheadBytes\":{},\"resistanceTier\":\"{}\"}}",
        errors.is_empty(),
        errors_json.join(","),
        json_escape(&sanitized_ips),
        overhead_bytes,
        resistance
    ))
}

struct QuotaEvalRow<'a> {
    id: &'a str,
    name: &'a str,
    enabled: bool,
    used_bytes: u128,
    limit_bytes: u128,
    effective_limit_gb: f64,
    utilization_pct: f64,
    status: &'static str,
    should_disable: bool,
}

/// Evaluates monthly traffic quotas across all VPN peers in Rust/WASM using 128-bit integer math.
/// Input protocol (newline-delimited):
///   Line 1: `policy|default_limit_gb=<f64>|warn_pct=<u64>|auto_disable=<0|1>`
///   Line N: `<id>\t<name>\t<enabled:0|1>\t<rx_bytes>\t<tx_bytes>\t<limit_gb_or_0>`
#[no_mangle]
pub extern "C" fn evaluate_traffic_quotas(ptr: *const u8, len: usize) -> i32 {
    if ptr.is_null() || len == 0 {
        return set_output(
            "{\"totalEvaluated\":0,\"unlimitedCount\":0,\"withinLimitCount\":0,\"warningCount\":0,\"exceededCount\":0,\"totalUsedBytes\":0,\"totalAllocatedLimitBytes\":0,\"disableIds\":[],\"warningIds\":[],\"clients\":[]}".to_string(),
        );
    }

    let raw_bytes = unsafe { slice::from_raw_parts(ptr, len) };
    let text = match str::from_utf8(raw_bytes) {
        Ok(t) => t,
        Err(_) => return set_output("{\"error\":\"Invalid UTF-8 quota payload\"}".to_string()),
    };

    const GIB_BYTES: f64 = 1_073_741_824.0;
    let mut default_limit_gb: f64 = 0.0;
    let mut warn_pct: f64 = 80.0;
    let mut auto_disable = true;

    let mut rows: Vec<QuotaEvalRow> = Vec::with_capacity(64);
    let mut unlimited_count: u64 = 0;
    let mut within_limit_count: u64 = 0;
    let mut warning_count: u64 = 0;
    let mut exceeded_count: u64 = 0;
    let mut total_used_bytes: u128 = 0;
    let mut total_limit_bytes: u128 = 0;
    let mut disable_ids: Vec<&str> = Vec::new();
    let mut warning_ids: Vec<&str> = Vec::new();

    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("policy|") {
            for part in rest.split('|') {
                if let Some((k, v)) = part.split_once('=') {
                    match k {
                        "default_limit_gb" => {
                            default_limit_gb = v.parse::<f64>().unwrap_or(0.0).max(0.0);
                        }
                        "warn_pct" => {
                            warn_pct = (v.parse::<f64>().unwrap_or(80.0)).clamp(10.0, 99.0);
                        }
                        "auto_disable" => {
                            auto_disable = v == "1" || v == "true";
                        }
                        _ => {}
                    }
                }
            }
            continue;
        }

        let mut cols = trimmed.split('\t');
        let id = match cols.next() {
            Some(v) if !v.is_empty() => v,
            _ => continue,
        };
        let name = cols.next().unwrap_or(id);
        let enabled = matches!(cols.next().unwrap_or("0"), "1" | "true");
        let rx = cols
            .next()
            .and_then(|v| v.parse::<u128>().ok())
            .unwrap_or(0);
        let tx = cols
            .next()
            .and_then(|v| v.parse::<u128>().ok())
            .unwrap_or(0);
        let client_limit_gb = cols
            .next()
            .and_then(|v| v.parse::<f64>().ok())
            .unwrap_or(0.0);

        let effective_limit_gb = if client_limit_gb > 0.0 {
            client_limit_gb
        } else if default_limit_gb > 0.0 {
            default_limit_gb
        } else {
            0.0
        };

        let used_bytes = rx.saturating_add(tx);
        total_used_bytes = total_used_bytes.saturating_add(used_bytes);

        let limit_bytes: u128 = if effective_limit_gb > 0.0 {
            (effective_limit_gb * GIB_BYTES).round() as u128
        } else {
            0
        };
        total_limit_bytes = total_limit_bytes.saturating_add(limit_bytes);

        let (utilization_pct, status, should_disable) = if limit_bytes == 0 {
            unlimited_count += 1;
            (0.0, "unlimited", false)
        } else {
            let pct = ((used_bytes as f64) / (limit_bytes as f64)) * 100.0;
            if used_bytes >= limit_bytes {
                exceeded_count += 1;
                if enabled && auto_disable {
                    disable_ids.push(id);
                }
                (pct, "exceeded", enabled && auto_disable)
            } else if pct >= warn_pct {
                warning_count += 1;
                if enabled {
                    warning_ids.push(id);
                }
                (pct, "warning", false)
            } else {
                within_limit_count += 1;
                (pct, "ok", false)
            }
        };

        rows.push(QuotaEvalRow {
            id,
            name,
            enabled,
            used_bytes,
            limit_bytes,
            effective_limit_gb,
            utilization_pct,
            status,
            should_disable,
        });
    }

    rows.sort_unstable_by(|a, b| {
        b.utilization_pct
            .partial_cmp(&a.utilization_pct)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.used_bytes.cmp(&a.used_bytes))
    });

    let clients_json: Vec<String> = rows
        .iter()
        .map(|r| {
            format!(
                "{{\"id\":\"{}\",\"name\":\"{}\",\"enabled\":{},\"usedBytes\":{},\"limitBytes\":{},\"effectiveLimitGb\":{:.2},\"utilizationPct\":{:.1},\"status\":\"{}\",\"shouldDisable\":{}}}",
                json_escape(r.id),
                json_escape(r.name),
                r.enabled,
                r.used_bytes,
                r.limit_bytes,
                r.effective_limit_gb,
                r.utilization_pct,
                r.status,
                r.should_disable
            )
        })
        .collect();

    let disable_json: Vec<String> = disable_ids
        .iter()
        .map(|id| format!("\"{}\"", json_escape(id)))
        .collect();
    let warn_json: Vec<String> = warning_ids
        .iter()
        .map(|id| format!("\"{}\"", json_escape(id)))
        .collect();

    set_output(format!(
        "{{\"totalEvaluated\":{},\"unlimitedCount\":{},\"withinLimitCount\":{},\"warningCount\":{},\"exceededCount\":{},\"totalUsedBytes\":{},\"totalAllocatedLimitBytes\":{},\"disableIds\":[{}],\"warningIds\":[{}],\"clients\":[{}]}}",
        rows.len(),
        unlimited_count,
        within_limit_count,
        warning_count,
        exceeded_count,
        total_used_bytes,
        total_limit_bytes,
        disable_json.join(","),
        warn_json.join(","),
        clients_json.join(",")
    ))
}
