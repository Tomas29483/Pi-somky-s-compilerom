//! Virtual machine detection from several independent signals; never one alone. The CPUID
//! hypervisor bit is deliberately not used: Windows with VBS/Hyper-V sets it on bare metal too.
use super::processes::Procs;
use super::Report;

const VENDOR_STRINGS: &[&str] = &[
    "virtualbox", "vbox", "innotek", "vmware", "qemu", "kvm", "bochs", "xen", "parallels", "bhyve",
    "virtual machine", "red hat virtio", "proxmox", "seabios",
];
const GUEST_PROCESSES: &[&str] = &[
    "vboxservice", "vboxtray", "vmtoolsd", "vm3dservice", "vmwaretray", "vmwareuser", "qemu-ga", "prl_tools",
    "prl_cc", "xenservice", "vmsrvc", "vmusrvc", "spice-vdagent", "spice-vdagentd",
];
/// MAC prefixes of virtual NICs as seen *inside* a guest.
const GUEST_MACS: &[([u8; 3], &str)] = &[
    ([0x08, 0x00, 0x27], "VirtualBox"),
    ([0x00, 0x0C, 0x29], "VMware"),
    ([0x00, 0x05, 0x69], "VMware"),
    ([0x00, 0x1C, 0x14], "VMware"),
    ([0x00, 0x50, 0x56], "VMware"),
    ([0x52, 0x54, 0x00], "QEMU/KVM"),
    ([0x00, 0x16, 0x3E], "Xen"),
    ([0x00, 0x1C, 0x42], "Parallels"),
    ([0x00, 0x15, 0x5D], "Hyper-V"),
];
/// PCI vendor IDs of emulated hardware.
const PCI_VENDORS: &[(&str, &str)] = &[
    ("VEN_80EE", "VirtualBox"),
    ("VEN_15AD", "VMware"),
    ("VEN_1AF4", "virtio (QEMU/KVM)"),
    ("VEN_1B36", "QEMU"),
    ("VEN_1234", "QEMU/Bochs VGA"),
    ("VEN_5853", "Xen"),
    ("VEN_1AB8", "Parallels"),
];

fn vendor_hit(s: &str) -> Option<&'static str> {
    let l = s.to_lowercase();
    VENDOR_STRINGS.iter().copied().find(|v| l.contains(v))
}

pub fn check(procs: &Procs) -> Report {
    let mut r = Report::new();
    let mut categories = 0u8;

    // 1. SMBIOS / firmware / board strings
    let mut smbios = Vec::new();
    for s in hardware_strings() {
        if let Some(v) = vendor_hit(&s) {
            smbios.push(format!("{s} [{v}]"));
        }
    }
    if !smbios.is_empty() {
        categories += 1;
        r.findings.push(format!("firmware/board: {}", smbios.join("; ")));
    }

    // 2. guest tools / drivers
    let guest = procs.find(GUEST_PROCESSES);
    if !guest.is_empty() {
        categories += 1;
        r.findings.push(format!("guest tools running: {}", guest.join(", ")));
    }

    // 3. virtual NICs (host-side virtual adapters such as VMnet or Hyper-V vEthernet are ignored)
    let mut macs = Vec::new();
    for a in super::network::adapters() {
        let d = a.description.to_lowercase();
        if d.contains("vmnet") || d.contains("host-only") || d.contains("hyper-v virtual ethernet") || d.contains("vethernet") {
            continue;
        }
        if let Some(m) = a.mac
            && let Some((_, who)) = GUEST_MACS.iter().find(|(p, _)| m[..3] == p[..]) {
                macs.push(format!("{} ({who})", a.name));
            }
    }
    if !macs.is_empty() {
        categories += 1;
        r.findings.push(format!("virtual NIC: {}", macs.join(", ")));
    }

    // 4. disks and other devices
    let mut devices = Vec::new();
    for s in device_strings() {
        if let Some(v) = vendor_hit(&s) {
            devices.push(format!("{s} [{v}]"));
        }
    }
    if !devices.is_empty() {
        categories += 1;
        devices.truncate(5);
        r.findings.push(format!("devices: {}", devices.join("; ")));
    }

    // 5. PCI vendor IDs
    let mut pci = Vec::new();
    for id in pci_ids() {
        let up = id.to_uppercase();
        if let Some((_, who)) = PCI_VENDORS.iter().find(|(v, _)| up.contains(v))
            && !pci.contains(&who.to_string()) {
                pci.push(who.to_string());
            }
    }
    if !pci.is_empty() {
        categories += 1;
        r.findings.push(format!("PCI devices: {}", pci.join(", ")));
    }

    r.severity = match categories {
        0 => 0,
        1 => 1,
        2 => 2,
        _ => 3,
    };
    r
}

#[cfg(windows)]
mod wmi_queries {
    use std::collections::HashMap;
    use wmi::{COMLibrary, Variant, WMIConnection};

    pub fn query(q: &str, fields: &[&str]) -> Vec<String> {
        let Ok(com) = COMLibrary::new().or_else(|_| COMLibrary::without_security()) else { return vec![] };
        let Ok(con) = WMIConnection::new(com) else { return vec![] };
        let rows: Vec<HashMap<String, Variant>> = con.raw_query(q).unwrap_or_default();
        let mut out = Vec::new();
        for row in rows {
            for f in fields {
                if let Some(Variant::String(s)) = row.get(*f)
                    && !s.trim().is_empty() {
                        out.push(s.trim().to_string());
                    }
            }
        }
        out
    }
}

#[cfg(windows)]
fn hardware_strings() -> Vec<String> {
    let mut v = wmi_queries::query("SELECT Manufacturer, Model FROM Win32_ComputerSystem", &["Manufacturer", "Model"]);
    v.extend(wmi_queries::query(
        "SELECT Manufacturer, SMBIOSBIOSVersion, SerialNumber FROM Win32_BIOS",
        &["Manufacturer", "SMBIOSBIOSVersion", "SerialNumber"],
    ));
    v.extend(wmi_queries::query("SELECT Manufacturer, Product FROM Win32_BaseBoard", &["Manufacturer", "Product"]));
    v
}

#[cfg(windows)]
fn device_strings() -> Vec<String> {
    let mut v = wmi_queries::query("SELECT Model FROM Win32_DiskDrive", &["Model"]);
    v.extend(wmi_queries::query("SELECT Name FROM Win32_VideoController", &["Name"]));
    v.extend(wmi_queries::query("SELECT Name FROM Win32_SCSIController", &["Name"]));
    v
}

#[cfg(windows)]
fn pci_ids() -> Vec<String> {
    wmi_queries::query("SELECT DeviceID FROM Win32_PnPEntity WHERE DeviceID LIKE 'PCI%'", &["DeviceID"])
}

#[cfg(not(windows))]
fn hardware_strings() -> Vec<String> {
    ["sys_vendor", "product_name", "board_vendor", "bios_vendor"]
        .iter()
        .filter_map(|f| std::fs::read_to_string(format!("/sys/class/dmi/id/{f}")).ok())
        .map(|s| s.trim().to_string())
        .collect()
}

#[cfg(not(windows))]
fn device_strings() -> Vec<String> {
    Vec::new()
}

#[cfg(not(windows))]
fn pci_ids() -> Vec<String> {
    Vec::new()
}
