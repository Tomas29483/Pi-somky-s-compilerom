//! Network adapters in use, the networks they reach, and internet reachability.
//! The exam network is 192.168.10.0/24 without internet; anything else connected is a lead.
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

use super::Report;

/// Exam network prefix (first three octets).
const EXAM_NET: [u8; 3] = [192, 168, 10];

#[derive(Debug)]
#[allow(dead_code)]
pub struct Adapter {
    pub name: String,
    pub description: String,
    pub kind: &'static str,
    pub mac: Option<[u8; 6]>,
    pub ipv4: Vec<[u8; 4]>,
    pub gateways: Vec<[u8; 4]>,
}

/// Internet reachable: a TCP connection to any well-known public address succeeds.
fn internet() -> Option<String> {
    let targets: [([u8; 4], u16); 4] = [([1, 1, 1, 1], 443), ([8, 8, 8, 8], 443), ([9, 9, 9, 9], 443), ([208, 67, 222, 222], 443)];
    for (ip, port) in targets {
        let addr: SocketAddr = (ip, port).into();
        if TcpStream::connect_timeout(&addr, Duration::from_millis(1500)).is_ok() {
            return Some(format!("{}.{}.{}.{}", ip[0], ip[1], ip[2], ip[3]));
        }
    }
    None
}

fn ip(a: &[u8; 4]) -> String {
    format!("{}.{}.{}.{}", a[0], a[1], a[2], a[3])
}

fn in_exam_net(a: &[u8; 4]) -> bool {
    a[..3] == EXAM_NET
}

pub fn check() -> Report {
    let mut r = Report::new();
    if let Some(addr) = internet() {
        r.add(3, format!("internet reachable ({addr})"));
    }
    let adapters = adapters();
    let connected: Vec<&Adapter> = adapters.iter().filter(|a| !a.gateways.is_empty()).collect();
    for a in &connected {
        let outside = a.gateways.iter().any(|g| !in_exam_net(g)) || a.ipv4.iter().all(|x| !in_exam_net(x));
        if outside {
            let gws: Vec<String> = a.gateways.iter().map(ip).collect();
            r.add(2, format!("other network: {} ({}) via {}", a.name, a.description, gws.join(", ")));
        }
    }
    if connected.len() > 1 {
        r.add(2, format!("{} adapters connected", connected.len()));
    }
    for a in &adapters {
        let d = a.description.to_lowercase();
        if a.kind == "mobile" || d.contains("remote ndis") || d.contains("rndis") || d.contains("bluetooth") && !a.ipv4.is_empty() {
            r.add(2, format!("tethering / mobile adapter: {} ({})", a.name, a.description));
        }
    }
    r
}

#[cfg(windows)]
pub fn adapters() -> Vec<Adapter> {
    use windows::Win32::NetworkManagement::IpHelper::{
        GetAdaptersAddresses, GAA_FLAG_INCLUDE_GATEWAYS, GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER,
        GAA_FLAG_SKIP_MULTICAST, IP_ADAPTER_ADDRESSES_LH,
    };
    use windows::Win32::NetworkManagement::Ndis::IfOperStatusUp;
    use windows::Win32::Networking::WinSock::{AF_INET, AF_UNSPEC, SOCKADDR_IN};

    let mut out = Vec::new();
    let flags = GAA_FLAG_INCLUDE_GATEWAYS | GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER;
    let mut size: u32 = 32 * 1024;
    let mut buf: Vec<u64> = Vec::new();
    // SAFETY: buffer sized as requested by GetAdaptersAddresses (u64 for alignment); the linked
    // list and the sockaddrs it points to live inside the buffer while we read them.
    unsafe {
        for _ in 0..3 {
            buf = vec![0u64; (size as usize).div_ceil(8)];
            let rc = GetAdaptersAddresses(AF_UNSPEC.0 as u32, flags, None, Some(buf.as_mut_ptr().cast()), &mut size);
            if rc == 0 {
                break;
            }
            if rc != 111 {
                // not ERROR_BUFFER_OVERFLOW
                return out;
            }
        }
        let mut p = buf.as_ptr() as *const IP_ADAPTER_ADDRESSES_LH;
        while !p.is_null() {
            let a = &*p;
            p = a.Next;
            if a.OperStatus != IfOperStatusUp || a.IfType == 24 {
                continue; // down, or loopback
            }
            let kind = match a.IfType {
                6 => "ethernet",
                71 => "wifi",
                23 | 243 | 244 => "mobile",
                131 => "tunnel",
                _ => "other",
            };
            let read_v4 = |sa: *const windows::Win32::Networking::WinSock::SOCKADDR| -> Option<[u8; 4]> {
                if sa.is_null() || (*sa).sa_family != AF_INET {
                    return None;
                }
                let v4 = &*(sa as *const SOCKADDR_IN);
                Some(v4.sin_addr.S_un.S_addr.to_ne_bytes())
            };
            let mut ipv4 = Vec::new();
            let mut u = a.FirstUnicastAddress;
            while !u.is_null() {
                if let Some(x) = read_v4((*u).Address.lpSockaddr) {
                    ipv4.push(x);
                }
                u = (*u).Next;
            }
            let mut gateways = Vec::new();
            let mut g = a.FirstGatewayAddress;
            while !g.is_null() {
                if let Some(x) = read_v4((*g).Address.lpSockaddr)
                    && x != [0, 0, 0, 0] {
                        gateways.push(x);
                    }
                g = (*g).Next;
            }
            let mac = (a.PhysicalAddressLength == 6).then(|| {
                let mut m = [0u8; 6];
                m.copy_from_slice(&a.PhysicalAddress[..6]);
                m
            });
            out.push(Adapter {
                name: a.FriendlyName.to_string().unwrap_or_default(),
                description: a.Description.to_string().unwrap_or_default(),
                kind,
                mac,
                ipv4,
                gateways,
            });
        }
    }
    out
}

#[cfg(not(windows))]
pub fn adapters() -> Vec<Adapter> {
    Vec::new()
}
