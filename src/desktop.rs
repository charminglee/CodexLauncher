use std::net::Ipv4Addr;

use anyhow::{Result, ensure};
use windows::Win32::Foundation::{CloseHandle, ERROR_INSUFFICIENT_BUFFER, FILETIME, WIN32_ERROR};
use windows::Win32::NetworkManagement::IpHelper::{
    GetExtendedTcpTable, MIB_TCPROW_OWNER_PID, TCP_TABLE_OWNER_PID_LISTENER,
};
use windows::Win32::Storage::Packaging::Appx::{
    FindPackagesByPackageFamily,
    GetPackageFamilyName,
    GetPackageFullName,
    PACKAGE_FILTER_HEAD,
    PACKAGE_FULL_NAME_MAX_LENGTH,
};
use windows::Win32::System::Com::{CLSCTX_LOCAL_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows::Win32::System::RemoteDesktop::ProcessIdToSessionId;
use windows::Win32::System::RestartManager::{
    CCH_RM_SESSION_KEY, RM_UNIQUE_PROCESS, RmEndSession, RmRegisterResources, RmShutdown, RmStartSession,
};
use windows::Win32::System::Threading::{
    GetProcessTimes, OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
};
use windows::Win32::UI::Shell::{AO_NONE, ApplicationActivationManager, IApplicationActivationManager};
use windows::core::{HSTRING, PWSTR};

pub const FAMILY: &str = "OpenAI.Codex_2p2nqsd0c76g0";

pub fn app_id() -> HSTRING {
    HSTRING::from(format!("{FAMILY}!App"))
}

pub fn package_version(pid: Option<u32>) -> Result<[u16; 4]> {
    let mut buffer = [0; PACKAGE_FULL_NAME_MAX_LENGTH as usize + 1];
    let mut len = buffer.len() as u32;
    let name = PWSTR(buffer.as_mut_ptr());
    unsafe {
        if let Some(pid) = pid {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid)?;
            let result = GetPackageFullName(handle, &mut len, Some(name));
            CloseHandle(handle)?;
            result.ok()?;
        } else {
            let mut count = 1;
            let mut package = PWSTR::null();
            FindPackagesByPackageFamily(
                &HSTRING::from(FAMILY),
                PACKAGE_FILTER_HEAD,
                &mut count,
                Some(&mut package),
                &mut len,
                Some(name),
                None,
            )
            .ok()?;
            ensure!(count == 1, "未找到唯一的 Codex 主包。");
        }
    }
    let full_name = String::from_utf16(&buffer[..len as usize - 1])?;
    let mut parts = full_name.split('_').nth(1).unwrap_or_default().split('.');
    let mut version = [0; 4];
    for part in &mut version {
        *part = parts.next().unwrap_or_default().parse()?;
    }
    ensure!(parts.next().is_none(), "Codex 包版本无效。");
    Ok(version)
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

pub fn instances() -> Result<Vec<RM_UNIQUE_PROCESS>> {
    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)?;
        let mut next = Process32FirstW(snapshot, &mut entry);
        let mut processes = Vec::new();
        while next.is_ok() {
            let name = entry.szExeFile.split(|&ch| ch == 0).next().unwrap();
            let name = String::from_utf16_lossy(name);
            if (name.eq_ignore_ascii_case("ChatGPT.exe") || name.eq_ignore_ascii_case("Codex.exe"))
                && let Some(process) = identity(entry.th32ProcessID)
            {
                processes.push((process, entry.th32ParentProcessID));
            }
            next = Process32NextW(snapshot, &mut entry);
        }
        CloseHandle(snapshot)?;
        Ok(processes
            .iter()
            .filter_map(|(process, parent)| {
                (!processes.iter().any(|(other, _)| other.dwProcessId == *parent)).then_some(*process)
            })
            .collect())
    }
}

fn identity(pid: u32) -> Option<RM_UNIQUE_PROCESS> {
    let mut session = 0;
    let mut current = 0;
    let mut created = FILETIME::default();
    let mut name = [0; 128];
    let mut size = name.len() as u32;
    let mut path = [0; 1024];
    let mut len = path.len() as u32;
    unsafe {
        ProcessIdToSessionId(std::process::id(), &mut current).ok()?;
        ProcessIdToSessionId(pid, &mut session).ok()?;
        if session != current {
            return None;
        }
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let valid = GetPackageFamilyName(handle, &mut size, Some(PWSTR(name.as_mut_ptr()))).is_ok()
            && String::from_utf16_lossy(&name[..size as usize - 1]) == FAMILY
            && QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, PWSTR(path.as_mut_ptr()), &mut len).is_ok()
            && GetProcessTimes(
                handle,
                &mut created,
                &mut FILETIME::default(),
                &mut FILETIME::default(),
                &mut FILETIME::default(),
            )
            .is_ok();
        let _ = CloseHandle(handle);
        if !valid {
            return None;
        }
    }
    let path = String::from_utf16_lossy(&path[..len as usize]).to_ascii_lowercase();
    (path.ends_with(r"\app\chatgpt.exe") || path.ends_with(r"\app\codex.exe")).then_some(RM_UNIQUE_PROCESS {
        dwProcessId: pid,
        ProcessStartTime: created,
    })
}

pub fn shutdown(process: RM_UNIQUE_PROCESS) -> Result<()> {
    let mut session = 0;
    let mut key = [0; CCH_RM_SESSION_KEY as usize + 1];
    unsafe {
        RmStartSession(&mut session, None, PWSTR(key.as_mut_ptr())).ok()?;
        // 以 PID 和创建时间限定旧实例，不强制终止拒绝退出的进程。
        let result = RmRegisterResources(session, None, Some(&[process]), None)
            .ok()
            .and_then(|_| RmShutdown(session, 0, None).ok());
        let _ = RmEndSession(session);
        result?;
    }
    Ok(())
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
                && identity(row.dwOwningPid).is_some())
            .then_some(port)
        })
        .collect())
}
