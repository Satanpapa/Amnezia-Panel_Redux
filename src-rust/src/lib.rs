use std::alloc::{alloc, dealloc, Layout};
use std::cell::RefCell;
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

/// High-performance streaming traffic log aggregator.
/// Input line format: `timestamp_sec,peer_name,rx_bytes,tx_bytes,rtt_ms`
#[no_mangle]
pub extern "C" fn aggregate_traffic_logs(ptr: *const u8, len: usize) -> i32 {
    if ptr.is_null() || len == 0 {
        return set_output(
            "{\"totalRecords\":0,\"validRecords\":0,\"totalRxBytes\":0,\"totalTxBytes\":0,\"avgRttMs\":0,\"p95RttMs\":0,\"anomalies\":0,\"topPeer\":\"-\",\"topPeerBytes\":0}".to_string(),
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
    let mut rtts: Vec<f64> = Vec::with_capacity(256);
    let mut anomalies: u64 = 0;

    // Simple linear peer accumulator (fast for typical peer counts without HashMap overhead)
    let mut peer_totals: Vec<(String, u64)> = Vec::with_capacity(32);

    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        total_records += 1;

        let mut parts = trimmed.split(',');
        let _ts = match parts.next() {
            Some(v) => v.trim(),
            None => continue,
        };
        let peer = match parts.next() {
            Some(v) if !v.trim().is_empty() => v.trim(),
            _ => continue,
        };
        let rx: u64 = match parts.next().and_then(|v| v.trim().parse::<u64>().ok()) {
            Some(v) => v,
            None => continue,
        };
        let tx: u64 = match parts.next().and_then(|v| v.trim().parse::<u64>().ok()) {
            Some(v) => v,
            None => continue,
        };
        let rtt: f64 = parts
            .next()
            .and_then(|v| v.trim().parse::<f64>().ok())
            .unwrap_or(0.0);

        valid_records += 1;
        total_rx = total_rx.saturating_add(rx);
        total_tx = total_tx.saturating_add(tx);
        rtt_sum += rtt;
        if rtt > 0.0 {
            rtts.push(rtt);
        }
        if rtt > 220.0 || rx == 0 {
            anomalies += 1;
        }

        let combined = rx.saturating_add(tx);
        if let Some(entry) = peer_totals.iter_mut().find(|(name, _)| name == peer) {
            entry.1 = entry.1.saturating_add(combined);
        } else {
            peer_totals.push((peer.to_string(), combined));
        }
    }

    rtts.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let p95_rtt = if rtts.is_empty() {
        0.0
    } else {
        let idx = ((rtts.len() as f64) * 0.95).floor() as usize;
        rtts[idx.min(rtts.len() - 1)]
    };
    let avg_rtt = if valid_records > 0 {
        rtt_sum / (valid_records as f64)
    } else {
        0.0
    };

    let (top_peer, top_bytes) = peer_totals
        .into_iter()
        .max_by_key(|(_, bytes)| *bytes)
        .unwrap_or_else(|| ("-".to_string(), 0));

    set_output(format!(
        "{{\"totalRecords\":{},\"validRecords\":{},\"totalRxBytes\":{},\"totalTxBytes\":{},\"avgRttMs\":{:.2},\"p95RttMs\":{:.2},\"anomalies\":{},\"topPeer\":\"{}\",\"topPeerBytes\":{}}}",
        total_records,
        valid_records,
        total_rx,
        total_tx,
        avg_rtt,
        p95_rtt,
        anomalies,
        json_escape(&top_peer),
        top_bytes
    ))
}

fn is_valid_header(val: &str) -> bool {
    let t = val.trim();
    if t.is_empty() {
        return false;
    }
    if let Ok(n) = t.parse::<u32>() {
        return n >= 1 && n <= 2_147_483_647;
    }
    if let Some((a, b)) = t.split_once('-') {
        if let (Ok(min), Ok(max)) = (a.trim().parse::<u32>(), b.trim().parse::<u32>()) {
            return min >= 1 && max <= 2_147_483_647 && min < max;
        }
    }
    false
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
    // Validate CPS tag tokens: <b 0x...>, <r N>, <rc N>, <rd N>, <t>, <c>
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
        let token: String = part.chars().filter(|c| !c.is_control() && !c.is_whitespace()).collect();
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

/// Sanitizes and validates protocol configuration payload passed as `key=value` lines.
#[no_mangle]
pub extern "C" fn sanitize_protocol_config(ptr: *const u8, len: usize) -> i32 {
    if ptr.is_null() || len == 0 {
        return set_output("{\"valid\":false,\"errors\":[\"Empty config payload\"]}".to_string());
    }
    let raw_bytes = unsafe { slice::from_raw_parts(ptr, len) };
    let text = match str::from_utf8(raw_bytes) {
        Ok(t) => t,
        Err(_) => return set_output("{\"valid\":false,\"errors\":[\"Invalid UTF-8\"]}".to_string()),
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
    let mut cps_list = [String::new(), String::new(), String::new(), String::new(), String::new()];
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
        for h in headers {
            if !is_valid_header(h) {
                errors.push(format!("Invalid magic header '{}'.", json_escape(h)));
            }
        }
        if h1 == h2 || h1 == h3 || h1 == h4 || h2 == h3 || h2 == h4 || h3 == h4 {
            errors.push("Magic headers H1-H4 must all be unique.".to_string());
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
