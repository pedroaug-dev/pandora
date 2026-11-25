// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
mod win_bootstrap {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr::{null, null_mut};

    const TOKEN_QUERY: u32 = 0x0008;
    const TOKEN_INTEGRITY_LEVEL: u32 = 25;
    const SECURITY_MANDATORY_HIGH_RID: u32 = 0x0000_3000;
    const SECURITY_MANDATORY_MEDIUM_RID: u32 = 0x0000_2000;
    const SE_GROUP_INTEGRITY: u32 = 0x0000_0020;
    const SAFER_SCOPEID_USER: u32 = 2;
    const SAFER_LEVELID_NORMALUSER: u32 = 0x20000;
    const SAFER_LEVEL_OPEN: u32 = 1;
    const CREATE_UNICODE_ENVIRONMENT: u32 = 0x0000_0400;
    const ERROR_ALREADY_EXISTS: u32 = 183;
    const SW_RESTORE: i32 = 9;

    #[repr(C)]
    struct SidIdentifierAuthority {
        value: [u8; 6],
    }

    #[repr(C)]
    struct SidAndAttributes {
        sid: *mut std::ffi::c_void,
        attributes: u32,
    }

    #[repr(C)]
    struct TokenMandatoryLabel {
        label: SidAndAttributes,
    }

    #[repr(C)]
    struct StartupInfoW {
        cb: u32,
        lp_reserved: *mut u16,
        lp_desktop: *mut u16,
        lp_title: *mut u16,
        dw_x: u32,
        dw_y: u32,
        dw_x_size: u32,
        dw_y_size: u32,
        dw_x_count_chars: u32,
        dw_y_count_chars: u32,
        dw_fill_attribute: u32,
        dw_flags: u32,
        w_show_window: u16,
        cb_reserved2: u16,
        lp_reserved2: *mut u8,
        h_std_input: isize,
        h_std_output: isize,
        h_std_error: isize,
    }

    #[repr(C)]
    struct ProcessInformation {
        h_process: isize,
        h_thread: isize,
        dw_process_id: u32,
        dw_thread_id: u32,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentProcess() -> isize;
        fn CloseHandle(h_object: isize) -> i32;
        fn GetCommandLineW() -> *const u16;
        fn CreateMutexW(
            lp_mutex_attributes: *mut std::ffi::c_void,
            b_initial_owner: i32,
            lp_name: *const u16,
        ) -> isize;
        fn GetLastError() -> u32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn FindWindowW(lp_class_name: *const u16, lp_window_name: *const u16) -> isize;
        fn ShowWindow(hwnd: isize, n_cmd_show: i32) -> i32;
        fn SetForegroundWindow(hwnd: isize) -> i32;
    }

    #[link(name = "advapi32")]
    extern "system" {
        fn OpenProcessToken(
            process_handle: isize,
            desired_access: u32,
            token_handle: *mut isize,
        ) -> i32;
        fn GetTokenInformation(
            token_handle: isize,
            token_information_class: u32,
            token_information: *mut std::ffi::c_void,
            token_information_length: u32,
            return_length: *mut u32,
        ) -> i32;
        fn SetTokenInformation(
            token_handle: isize,
            token_information_class: u32,
            token_information: *mut std::ffi::c_void,
            token_information_length: u32,
        ) -> i32;
        fn AllocateAndInitializeSid(
            p_identifier_authority: *const SidIdentifierAuthority,
            n_sub_authority_count: u8,
            n_sub_authority0: u32,
            n_sub_authority1: u32,
            n_sub_authority2: u32,
            n_sub_authority3: u32,
            n_sub_authority4: u32,
            n_sub_authority5: u32,
            n_sub_authority6: u32,
            n_sub_authority7: u32,
            p_sid: *mut *mut std::ffi::c_void,
        ) -> i32;
        fn FreeSid(p_sid: *mut std::ffi::c_void) -> *mut std::ffi::c_void;
        fn GetLengthSid(p_sid: *mut std::ffi::c_void) -> u32;
        fn GetSidSubAuthorityCount(psid: *mut std::ffi::c_void) -> *mut u8;
        fn GetSidSubAuthority(psid: *mut std::ffi::c_void, n_sub_authority: u32) -> *mut u32;
        fn SaferCreateLevel(
            dw_scope_id: u32,
            dw_level_id: u32,
            open_flags: u32,
            p_level_handle: *mut isize,
            lp_reserved: *mut std::ffi::c_void,
        ) -> i32;
        fn SaferComputeTokenFromLevel(
            level_handle: isize,
            in_access_token: isize,
            out_access_token: *mut isize,
            dw_flags: u32,
            lp_reserved: *mut std::ffi::c_void,
        ) -> i32;
        fn SaferCloseLevel(level_handle: isize) -> i32;
        fn CreateProcessAsUserW(
            h_token: isize,
            lp_application_name: *const u16,
            lp_command_line: *mut u16,
            lp_process_attributes: *mut std::ffi::c_void,
            lp_thread_attributes: *mut std::ffi::c_void,
            b_inherit_handles: i32,
            dw_creation_flags: u32,
            lp_environment: *mut std::ffi::c_void,
            lp_current_directory: *const u16,
            lp_startup_info: *const StartupInfoW,
            lp_process_information: *mut ProcessInformation,
        ) -> i32;
    }

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    /// Single-instance guard: if Pandora is already running, focus its existing window and return `true` so caller exits cleanly.
    pub fn focus_existing_instance_if_running() -> Option<isize> {
        unsafe {
            let mutex_name = to_wide("Local\\PandoraSunFoxSingleInstance_v1");
            let handle = CreateMutexW(null_mut(), 1, mutex_name.as_ptr());
            if handle != 0 && GetLastError() == ERROR_ALREADY_EXISTS {
                let title = to_wide("Pandora");
                let hwnd = FindWindowW(null(), title.as_ptr());
                if hwnd != 0 {
                    ShowWindow(hwnd, SW_RESTORE);
                    SetForegroundWindow(hwnd);
                }
                CloseHandle(handle);
                return None;
            }
            Some(handle)
        }
    }

    fn is_high_integrity() -> bool {
        unsafe {
            let mut token: isize = 0;
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
                return false;
            }
            let mut needed: u32 = 0;
            GetTokenInformation(token, TOKEN_INTEGRITY_LEVEL, null_mut(), 0, &mut needed);
            if needed == 0 {
                CloseHandle(token);
                return false;
            }
            let mut buf = vec![0u8; needed as usize];
            let ok = GetTokenInformation(
                token,
                TOKEN_INTEGRITY_LEVEL,
                buf.as_mut_ptr() as *mut _,
                needed,
                &mut needed,
            );
            CloseHandle(token);
            if ok == 0 {
                return false;
            }
            let tml = &*(buf.as_ptr() as *const TokenMandatoryLabel);
            if tml.label.sid.is_null() {
                return false;
            }
            let count_ptr = GetSidSubAuthorityCount(tml.label.sid);
            if count_ptr.is_null() || *count_ptr == 0 {
                return false;
            }
            let rid_ptr = GetSidSubAuthority(tml.label.sid, (*count_ptr as u32) - 1);
            if rid_ptr.is_null() {
                return false;
            }
            *rid_ptr >= SECURITY_MANDATORY_HIGH_RID
        }
    }

    /// Ensures WebView2 initializes cleanly even when launched from the built-in Windows
    /// Administrator account or an elevated shell (avoids UIPI 0x80070578).
    pub fn ensure_standard_integrity_for_webview2() -> bool {
        if std::env::var_os("PANDORA_STANDARD_TOKEN").is_some() {
            return false;
        }
        if !is_high_integrity() {
            return false;
        }

        std::env::set_var("PANDORA_STANDARD_TOKEN", "1");

        unsafe {
            let mut level: isize = 0;
            if SaferCreateLevel(
                SAFER_SCOPEID_USER,
                SAFER_LEVELID_NORMALUSER,
                SAFER_LEVEL_OPEN,
                &mut level,
                null_mut(),
            ) == 0
            {
                return false;
            }

            let mut normal_token: isize = 0;
            let computed =
                SaferComputeTokenFromLevel(level, 0, &mut normal_token, 0, null_mut()) != 0;
            SaferCloseLevel(level);
            if !computed || normal_token == 0 {
                return false;
            }

            // Explicitly set token Mandatory Integrity Level to Medium (S-1-16-8192)
            let authority = SidIdentifierAuthority {
                value: [0, 0, 0, 0, 0, 16],
            };
            let mut medium_sid: *mut std::ffi::c_void = null_mut();
            if AllocateAndInitializeSid(
                &authority,
                1,
                SECURITY_MANDATORY_MEDIUM_RID,
                0,
                0,
                0,
                0,
                0,
                0,
                0,
                &mut medium_sid,
            ) != 0
            {
                let mut tml = TokenMandatoryLabel {
                    label: SidAndAttributes {
                        sid: medium_sid,
                        attributes: SE_GROUP_INTEGRITY,
                    },
                };
                let size = std::mem::size_of::<TokenMandatoryLabel>() as u32 + GetLengthSid(medium_sid);
                SetTokenInformation(
                    normal_token,
                    TOKEN_INTEGRITY_LEVEL,
                    &mut tml as *mut _ as *mut _,
                    size,
                );
                FreeSid(medium_sid);
            }

            let exe_path = match std::env::current_exe() {
                Ok(p) => p,
                Err(_) => {
                    CloseHandle(normal_token);
                    return false;
                }
            };
            let exe_wide: Vec<u16> = OsStr::new(&exe_path)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();

            let cmd_ptr = GetCommandLineW();
            let mut cmd_len = 0usize;
            while *cmd_ptr.add(cmd_len) != 0 {
                cmd_len += 1;
            }
            let mut cmd_wide = Vec::with_capacity(cmd_len + 1);
            for i in 0..cmd_len {
                cmd_wide.push(*cmd_ptr.add(i));
            }
            cmd_wide.push(0);

            let mut si: StartupInfoW = std::mem::zeroed();
            si.cb = std::mem::size_of::<StartupInfoW>() as u32;
            let mut pi: ProcessInformation = std::mem::zeroed();

            let launched = CreateProcessAsUserW(
                normal_token,
                exe_wide.as_ptr(),
                cmd_wide.as_mut_ptr(),
                null_mut(),
                null_mut(),
                0,
                CREATE_UNICODE_ENVIRONMENT,
                null_mut(),
                null(),
                &si,
                &mut pi,
            ) != 0;

            CloseHandle(normal_token);
            if launched {
                if pi.h_thread != 0 {
                    CloseHandle(pi.h_thread);
                }
                if pi.h_process != 0 {
                    CloseHandle(pi.h_process);
                }
                return true;
            }
            false
        }
    }

    pub fn configure_portable_webview2_cache() {
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                if dir.join("portable.flag").exists() {
                    let wv2_dir = dir.join("temp").join("webview2");
                    let _ = std::fs::create_dir_all(&wv2_dir);
                    std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", wv2_dir);
                }
            }
        }
    }
}

fn main() {
    #[cfg(windows)]
    let _instance_guard = {
        if win_bootstrap::ensure_standard_integrity_for_webview2() {
            return;
        }
        let Some(guard) = win_bootstrap::focus_existing_instance_if_running() else {
            return;
        };
        win_bootstrap::configure_portable_webview2_cache();
        guard
    };

    pandora_lib::run()
}
