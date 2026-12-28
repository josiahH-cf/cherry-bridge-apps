use std::{io, path::Path, process::Command};

/// Open one of our own pages, or an email to us, with the program that the person chose for it.
/// Nothing else is ever opened from here.
pub fn open_address(address: &str) -> io::Result<()> {
    let ours = ["https://cherrybridge.ai/", "mailto:info@cherrybridge.ai?"];
    if !ours.iter().any(|start| address.starts_with(start)) {
        return Err(io::Error::from(io::ErrorKind::PermissionDenied));
    }
    system::open(address)
}

/// Show a file in its folder.
pub fn show_file(file: &Path) -> io::Result<()> {
    system::show(file)
}

/// The name and version of the system, such as "Windows 11, build 26100".
pub fn system_name() -> String {
    system::name()
}

#[cfg(not(windows))]
fn run(command: &mut Command) -> io::Result<()> {
    if command.status()?.success() {
        Ok(())
    } else {
        Err(io::Error::from(io::ErrorKind::NotFound))
    }
}

#[cfg(windows)]
mod system {
    use super::*;
    use std::{ffi::OsStr, os::windows::ffi::OsStrExt, os::windows::process::CommandExt, ptr};
    use windows_sys::{
        Wdk::System::SystemServices::RtlGetVersion,
        Win32::{
            System::SystemInformation::OSVERSIONINFOW,
            UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
        },
    };

    pub fn open(address: &str) -> io::Result<()> {
        let wide = |text: &str| -> Vec<u16> { OsStr::new(text).encode_wide().chain([0]).collect() };
        let (verb, address) = (wide("open"), wide(address));
        // SAFETY: both texts end with a zero and live until the call is over.
        let answer = unsafe {
            ShellExecuteW(
                ptr::null_mut(),
                verb.as_ptr(),
                address.as_ptr(),
                ptr::null(),
                ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        // Everything up to 32 is an error.
        if answer as usize > 32 {
            Ok(())
        } else {
            Err(io::Error::from(io::ErrorKind::NotFound))
        }
    }

    pub fn show(file: &Path) -> io::Result<()> {
        // It answers with an error also when it worked.
        let words = format!("/select,\"{}\"", file.display());
        Command::new("explorer.exe")
            .raw_arg(words)
            .spawn()
            .map(drop)
    }

    pub fn name() -> String {
        let mut version = OSVERSIONINFOW {
            dwOSVersionInfoSize: size_of::<OSVERSIONINFOW>() as u32,
            ..Default::default()
        };
        // SAFETY: the size is set, and it writes only into this value.
        unsafe { RtlGetVersion(&mut version) };
        let build = version.dwBuildNumber;
        let name = if build >= 22_000 {
            11
        } else {
            version.dwMajorVersion
        };
        format!("Windows {name}, build {build}")
    }
}

#[cfg(target_os = "macos")]
mod system {
    use super::*;

    pub fn open(address: &str) -> io::Result<()> {
        run(Command::new("/usr/bin/open").arg(address))
    }

    pub fn show(file: &Path) -> io::Result<()> {
        run(Command::new("/usr/bin/open").arg("-R").arg(file))
    }

    pub fn name() -> String {
        let version = Command::new("/usr/bin/sw_vers")
            .arg("-productVersion")
            .output();
        let version = version.map(|said| String::from_utf8_lossy(&said.stdout).trim().to_owned());
        format!("macOS {}", version.unwrap_or_default())
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod system {
    use super::*;

    pub fn open(address: &str) -> io::Result<()> {
        run(Command::new("xdg-open").arg(address))
    }

    pub fn show(file: &Path) -> io::Result<()> {
        open(&file.parent().unwrap_or(file).to_string_lossy())
    }

    pub fn name() -> String {
        std::env::consts::OS.into()
    }
}
