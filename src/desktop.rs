use std::net::Ipv4Addr;

use anyhow::{Result, ensure};
use windows::Win32::Foundation::{CloseHandle, ERROR_INSUFFICIENT_BUFFER, WIN32_ERROR};
use windows::Win32::NetworkManagement::IpHelper::{
    GetExtendedTcpTable, MIB_TCPROW_OWNER_PID, TCP_TABLE_OWNER_PID_LISTENER,
};
use windows::Win32::Storage::Packaging::Appx::GetPackageFamilyName;
use windows::Win32::System::Com::{CLSCTX_LOCAL_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::Threading::{
    OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
use windows::Win32::UI::Shell::{AO_NONE, ApplicationActivationManager, IApplicationActivationManager};
use windows::core::{HSTRING, PWSTR};

const FAMILY: &str = "OpenAI.Codex_2p2nqsd0c76g0";

pub fn app_id() -> HSTRING {
    HSTRING::from(format!("{FAMILY}!App"))
}

pub fn launch(port: Option<u16>) -> Result<()> {
    let args = port.map_or_else(String::new, |p| {
        format!("--remote-debugging-address=127.0.0.1 --remote-debugging-port={p}")
    });
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let manager: IApplicationActivationManager =
            CoCreateInstance(&ApplicationActivationManager, None, CLSCTX_LOCAL_SERVER)?;
        manager.ActivateApplication(&app_id(), &HSTRING::from(args), AO_NONE)?;
    }
    Ok(())
}

pub fn running() -> Result<bool> {
    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)?;
        let mut next = Process32FirstW(snapshot, &mut entry);
        let mut found = false;
        while next.is_ok() {
            let name = entry.szExeFile.split(|&ch| ch == 0).next().unwrap();
            let name = String::from_utf16_lossy(name);
            if (name.eq_ignore_ascii_case("ChatGPT.exe") || name.eq_ignore_ascii_case("Codex.exe"))
                && is_desktop(entry.th32ProcessID)
            {
                found = true;
                break;
            }
            next = Process32NextW(snapshot, &mut entry);
        }
        CloseHandle(snapshot)?;
        Ok(found)
    }
}

fn is_desktop(pid: u32) -> bool {
    let mut name = [0; 128];
    let mut size = name.len() as u32;
    let mut path = [0; 1024];
    let mut len = path.len() as u32;
    unsafe {
        let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
            return false;
        };
        let valid = GetPackageFamilyName(handle, &mut size, Some(PWSTR(name.as_mut_ptr()))).is_ok()
            && String::from_utf16_lossy(&name[..size as usize - 1]) == FAMILY
            && QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, PWSTR(path.as_mut_ptr()), &mut len).is_ok();
        let _ = CloseHandle(handle);
        if !valid {
            return false;
        }
    }
    let path = String::from_utf16_lossy(&path[..len as usize]).to_ascii_lowercase();
    path.ends_with(r"\app\chatgpt.exe") || path.ends_with(r"\app\codex.exe")
}

pub fn ports(expected: Option<u16>) -> Result<Vec<u16>> {
    // MIB_TCPTABLE_OWNER_PID 首个 DWORD 是行数，后续是 4 字节对齐的 TCP 行。
    let mut bytes = 4096;
    let mut buffer = Vec::<u32>::new();
    loop {
        buffer.resize((bytes as usize).div_ceil(4), 0);
        let status = unsafe {
            GetExtendedTcpTable(
                Some(buffer.as_mut_ptr().cast()),
                &mut bytes,
                false,
                2,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            )
        };
        if WIN32_ERROR(status) != ERROR_INSUFFICIENT_BUFFER {
            WIN32_ERROR(status).ok()?;
            break;
        }
    }
    let count = buffer[0] as usize;
    ensure!(count * size_of::<MIB_TCPROW_OWNER_PID>() <= (buffer.len() - 1) * 4);
    let rows = unsafe { std::slice::from_raw_parts(buffer[1..].as_ptr().cast::<MIB_TCPROW_OWNER_PID>(), count) };
    Ok(rows
        .iter()
        .filter_map(|row| {
            let port = u16::from_be(row.dwLocalPort as u16);
            (row.dwLocalAddr.to_ne_bytes() == Ipv4Addr::LOCALHOST.octets()
                && expected.is_none_or(|p| p == port)
                && is_desktop(row.dwOwningPid))
            .then_some(port)
        })
        .collect())
}
