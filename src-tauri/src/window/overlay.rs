use serde::Serialize;
use std::sync::atomic::AtomicU8;
use std::sync::{Mutex, OnceLock};
use tauri::WebviewWindow;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayInfo {
    pub id: String,
    pub index: usize,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub is_primary: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum LayerMode {
    Desktop = 0,
    Topmost = 1,
    Stage = 2,
}

static CURRENT_LAYER_MODE: AtomicU8 = AtomicU8::new(LayerMode::Desktop as u8);
static TARGET_DISPLAY_ID: OnceLock<Mutex<Option<String>>> = OnceLock::new();

fn target_display_lock() -> &'static Mutex<Option<String>> {
    TARGET_DISPLAY_ID.get_or_init(|| Mutex::new(None))
}

pub fn store_target_display_id(display_id: Option<&str>) {
    if let Ok(mut guard) = target_display_lock().lock() {
        *guard = display_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
    }
}

fn current_target_display_id() -> Option<String> {
    target_display_lock().lock().ok().and_then(|g| g.clone())
}

#[cfg(windows)]
mod win {
    use super::{current_target_display_id, DisplayInfo, LayerMode, CURRENT_LAYER_MODE};
    use std::sync::atomic::Ordering;
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::{
        BOOL, GetLastError, SetLastError, ERROR_SUCCESS, HWND, LPARAM, LRESULT, POINT, RECT,
        WPARAM,
    };
    use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_EXCLUDED_FROM_PEEK};
    use windows::Win32::Graphics::Gdi::{
        EnumDisplayMonitors, GetMonitorInfoW, MonitorFromPoint, HDC, HMONITOR, MONITORINFO,
        MONITORINFOEXW, MONITOR_DEFAULTTOPRIMARY,
    };
    use windows::Win32::UI::Shell::{
        DefSubclassProc, SHQueryUserNotificationState, SetWindowSubclass,
        QUNS_RUNNING_D3D_FULL_SCREEN,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, EnumWindows, FindWindowExW, FindWindowW, GetClassNameW, GetCursorPos,
        GetForegroundWindow, GetWindow, GetWindowLongPtrW, GetWindowRect, IsIconic,
        IsWindowVisible, SetForegroundWindow, SetWindowLongPtrW, SetWindowPos, ShowWindow,
        GWLP_HWNDPARENT, GWL_EXSTYLE, GWL_STYLE, GW_HWNDPREV, HWND_BOTTOM, HWND_NOTOPMOST,
        HWND_TOP, HWND_TOPMOST, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
        SWP_NOZORDER, SWP_SHOWWINDOW, SW_HIDE, SW_SHOW, WINDOWPOS, WM_DISPLAYCHANGE,
        WM_WINDOWPOSCHANGING, WS_CAPTION, WS_CLIPSIBLINGS, WS_EX_APPWINDOW, WS_EX_LAYERED,
        WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_EX_WINDOWEDGE,
        WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU, WS_THICKFRAME, WS_VISIBLE,
    };

    const SUBCLASS_ID: usize = 0x4D55_524D;

    unsafe extern "system" fn enum_workerw_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let mut class_buf = [0u16; 64];
        let len = GetClassNameW(hwnd, &mut class_buf) as usize;
        if len > 0 && String::from_utf16_lossy(&class_buf[..len]) == "WorkerW" {
            if let Ok(def_view) =
                FindWindowExW(hwnd, HWND::default(), w!("SHELLDLL_DefView"), PCWSTR::null())
            {
                if !def_view.0.is_null() {
                    let out = &mut *(lparam.0 as *mut Option<HWND>);
                    *out = Some(hwnd);
                    return BOOL(0);
                }
            }
        }
        BOOL(1)
    }

    pub fn find_desktop_host() -> Option<HWND> {
        unsafe {
            if let Ok(progman) = FindWindowW(w!("Progman"), PCWSTR::null()) {
                if !progman.0.is_null() {
                    if let Ok(def_view) = FindWindowExW(
                        progman,
                        HWND::default(),
                        w!("SHELLDLL_DefView"),
                        PCWSTR::null(),
                    ) {
                        if !def_view.0.is_null() {
                            return Some(progman);
                        }
                    }
                }
            }

            let mut workerw: Option<HWND> = None;
            let _ = EnumWindows(
                Some(enum_workerw_proc),
                LPARAM(&mut workerw as *mut Option<HWND> as isize),
            );
            workerw
        }
    }

    pub fn above_desktop_anchor(overlay_hwnd: HWND, host: HWND) -> Option<HWND> {
        unsafe {
            let Ok(prev) = GetWindow(host, GW_HWNDPREV) else {
                return Some(HWND_TOP);
            };
            if prev.0.is_null() {
                return Some(HWND_TOP);
            }
            if prev == overlay_hwnd {
                return None;
            }
            let ex = GetWindowLongPtrW(prev, GWL_EXSTYLE);
            if (ex & WS_EX_TOPMOST.0 as isize) != 0 {
                Some(HWND_TOP)
            } else {
                Some(prev)
            }
        }
    }

    unsafe fn set_window_long_checked(hwnd: HWND, index: i32, value: isize) -> Result<(), String> {
        SetLastError(ERROR_SUCCESS);
        let prev = SetWindowLongPtrW(hwnd, windows::Win32::UI::WindowsAndMessaging::WINDOW_LONG_PTR_INDEX(index), value);
        if prev == 0 {
            let err = GetLastError();
            if err != ERROR_SUCCESS {
                return Err(format!("SetWindowLongPtrW({index}) failed with Win32 error {err:?}"));
            }
        }
        Ok(())
    }

    unsafe fn set_desktop_owner(hwnd: HWND, host: Option<HWND>) {
        let owner = host.map_or(0, |h| h.0 as isize);
        let _ = set_window_long_checked(hwnd, GWLP_HWNDPARENT.0, owner);
    }

    unsafe extern "system" fn overlay_subclass_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _uid: usize,
        _ref_data: usize,
    ) -> LRESULT {
        if msg == WM_WINDOWPOSCHANGING {
            let mode = CURRENT_LAYER_MODE.load(Ordering::Relaxed);
            if mode == LayerMode::Desktop as u8 && lparam.0 != 0 {
                let wp = &mut *(lparam.0 as *mut WINDOWPOS);
                wp.flags |= SWP_NOACTIVATE;
                if (wp.flags.0 & SWP_NOZORDER.0) == 0 && wp.hwndInsertAfter != HWND_NOTOPMOST {
                    if let Some(host) = find_desktop_host() {
                        match above_desktop_anchor(hwnd, host) {
                            Some(anchor) => wp.hwndInsertAfter = anchor,
                            None => wp.flags |= SWP_NOZORDER,
                        }
                    } else {
                        wp.hwndInsertAfter = HWND_BOTTOM;
                    }
                }
            }
        } else if msg == WM_DISPLAYCHANGE {
            let _ = resize_to_target_monitor(hwnd, current_layer_mode(), false);
        }
        DefSubclassProc(hwnd, msg, wparam, lparam)
    }

    fn current_layer_mode() -> LayerMode {
        match CURRENT_LAYER_MODE.load(Ordering::Relaxed) {
            1 => LayerMode::Topmost,
            2 => LayerMode::Stage,
            _ => LayerMode::Desktop,
        }
    }

    const MONITORINFOF_PRIMARY: u32 = 1;

    unsafe extern "system" fn enum_monitors_proc(
        hmon: HMONITOR,
        _hdc: HDC,
        _rc: *mut RECT,
        lparam: LPARAM,
    ) -> BOOL {
        let mut mi = MONITORINFOEXW::default();
        mi.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        if GetMonitorInfoW(hmon, &mut mi.monitorInfo as *mut MONITORINFO).as_bool() {
            let rc = mi.monitorInfo.rcMonitor;
            let nul_pos = mi
                .szDevice
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(mi.szDevice.len());
            let id = String::from_utf16_lossy(&mi.szDevice[..nul_pos]);
            let is_primary = (mi.monitorInfo.dwFlags & MONITORINFOF_PRIMARY) != 0;
            let list = &mut *(lparam.0 as *mut Vec<DisplayInfo>);
            list.push(DisplayInfo {
                id,
                index: 0,
                x: rc.left,
                y: rc.top,
                width: (rc.right - rc.left).max(1),
                height: (rc.bottom - rc.top).max(1),
                is_primary,
            });
        }
        BOOL(1)
    }

    pub fn enumerate_displays() -> Vec<DisplayInfo> {
        let mut list = Vec::<DisplayInfo>::new();
        unsafe {
            let _ = EnumDisplayMonitors(
                HDC::default(),
                None,
                Some(enum_monitors_proc),
                LPARAM(&mut list as *mut Vec<DisplayInfo> as isize),
            );
        }
        list.sort_by(|a, b| a.x.cmp(&b.x).then_with(|| a.y.cmp(&b.y)).then_with(|| a.id.cmp(&b.id)));
        for (i, d) in list.iter_mut().enumerate() {
            d.index = i + 1;
        }
        list
    }

    pub fn primary_monitor_rect() -> RECT {
        unsafe {
            let pt = windows::Win32::Foundation::POINT { x: 0, y: 0 };
            let hmon = MonitorFromPoint(pt, MONITOR_DEFAULTTOPRIMARY);
            let mut mi = MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            if GetMonitorInfoW(hmon, &mut mi).as_bool() {
                mi.rcMonitor
            } else {
                RECT { left: 0, top: 0, right: 1920, bottom: 1080 }
            }
        }
    }

    pub fn target_monitor_rect() -> RECT {
        if let Some(target_id) = current_target_display_id() {
            for d in enumerate_displays() {
                if d.id == target_id {
                    return RECT {
                        left: d.x,
                        top: d.y,
                        right: d.x + d.width,
                        bottom: d.y + d.height,
                    };
                }
            }
        }
        primary_monitor_rect()
    }

    pub fn resize_to_target_monitor(
        hwnd: HWND,
        mode: LayerMode,
        frame_changed: bool,
    ) -> Result<(), String> {
        let rc = target_monitor_rect();
        let mut flags = SWP_NOACTIVATE | SWP_SHOWWINDOW;
        if frame_changed {
            flags |= SWP_FRAMECHANGED;
        }
        let insert_after = match mode {
            LayerMode::Topmost => HWND_TOPMOST,
            LayerMode::Stage => {
                flags |= SWP_NOZORDER;
                HWND::default()
            }
            LayerMode::Desktop => {
                if let Some(host) = find_desktop_host() {
                    unsafe { set_desktop_owner(hwnd, Some(host)) };
                    match above_desktop_anchor(hwnd, host) {
                        Some(anchor) => anchor,
                        None => {
                            flags |= SWP_NOZORDER;
                            HWND::default()
                        }
                    }
                } else {
                    HWND_BOTTOM
                }
            }
        };
        unsafe {
            SetWindowPos(
                hwnd,
                insert_after,
                rc.left,
                rc.top,
                rc.right - rc.left,
                rc.bottom - rc.top,
                flags,
            )
            .map_err(|e| format!("SetWindowPos failed: {e}"))
        }
    }

    pub fn apply_overlay_styles(hwnd: HWND, mode: LayerMode) -> Result<(), String> {
        CURRENT_LAYER_MODE.store(mode as u8, Ordering::Relaxed);
        unsafe {
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let desired_ex = (ex
                & !((WS_EX_APPWINDOW.0 as isize) | (WS_EX_WINDOWEDGE.0 as isize)))
                | (WS_EX_LAYERED.0 as isize)
                | (WS_EX_TRANSPARENT.0 as isize)
                | (WS_EX_TOOLWINDOW.0 as isize)
                | (WS_EX_NOACTIVATE.0 as isize);
            set_window_long_checked(hwnd, GWL_EXSTYLE.0, desired_ex)?;

            strip_to_popup_style(hwnd, true)?;

            match mode {
                LayerMode::Desktop => set_desktop_owner(hwnd, find_desktop_host()),
                LayerMode::Topmost | LayerMode::Stage => set_desktop_owner(hwnd, None),
            }

            // Keep overlay visible during Windows DWM Aero Peek / taskbar thumbnail live previews
            let exclude_from_peek = BOOL(1);
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_EXCLUDED_FROM_PEEK,
                &exclude_from_peek as *const BOOL as *const std::ffi::c_void,
                std::mem::size_of::<BOOL>() as u32,
            );

            if !SetWindowSubclass(hwnd, Some(overlay_subclass_proc), SUBCLASS_ID, 0).as_bool() {
                return Err("SetWindowSubclass failed".to_string());
            }
        }
        resize_to_target_monitor(hwnd, mode, true)
    }

    /// Strips caption/frame bits back to a borderless WS_POPUP. tao's `apply_diff`
    /// (run by `set_ignore_cursor_events`) rewrites GWL_STYLE with WS_CAPTION etc.
    unsafe fn strip_to_popup_style(hwnd: HWND, visible: bool) -> Result<(), String> {
        let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
        let mut desired_style = (style
            & !((WS_CAPTION.0 as isize)
                | (WS_THICKFRAME.0 as isize)
                | (WS_MINIMIZEBOX.0 as isize)
                | (WS_MAXIMIZEBOX.0 as isize)
                | (WS_SYSMENU.0 as isize)))
            | (WS_POPUP.0 as isize)
            | (WS_CLIPSIBLINGS.0 as isize);
        if visible {
            desired_style |= WS_VISIBLE.0 as isize;
        }
        set_window_long_checked(hwnd, GWL_STYLE.0, desired_style)
    }

    unsafe fn set_excluded_from_peek(hwnd: HWND, excluded: bool) {
        let val = BOOL(if excluded { 1 } else { 0 });
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_EXCLUDED_FROM_PEEK,
            &val as *const BOOL as *const std::ffi::c_void,
            std::mem::size_of::<BOOL>() as u32,
        );
    }

    pub fn update_layer_mode(
        window: &tauri::WebviewWindow,
        hwnd: HWND,
        mode: LayerMode,
    ) -> Result<(), String> {
        let prev_mode = current_layer_mode();
        CURRENT_LAYER_MODE.store(mode as u8, Ordering::Relaxed);
        let result = update_layer_mode_inner(window, hwnd, prev_mode, mode);
        if let Err(e) = &result {
            // Roll the window back so it never stays half-converted (e.g. an invisible,
            // non-click-through full-screen window while config still says Desktop).
            eprintln!("[murmur] layer transition {prev_mode:?} -> {mode:?} failed: {e}; rolling back");
            CURRENT_LAYER_MODE.store(prev_mode as u8, Ordering::Relaxed);
            if let Err(rb) = update_layer_mode_inner(window, hwnd, mode, prev_mode) {
                eprintln!("[murmur] layer rollback to {prev_mode:?} failed: {rb}");
            }
        }
        result
    }

    fn update_layer_mode_inner(
        window: &tauri::WebviewWindow,
        hwnd: HWND,
        prev_mode: LayerMode,
        mode: LayerMode,
    ) -> Result<(), String> {
        unsafe {
            match mode {
                LayerMode::Stage => {
                    // tao rewrites GWL_STYLE/GWL_EXSTYLE from its own flags and calls
                    // ShowWindow, so run it first and do every manual style change after it.
                    window
                        .set_ignore_cursor_events(false)
                        .map_err(|e| format!("set_ignore_cursor_events(false) failed: {e}"))?;

                    // Hide briefly before flipping WS_EX_TOOLWINDOW -> WS_EX_APPWINDOW
                    // so Windows Explorer reliably adds the taskbar button.
                    let _ = ShowWindow(hwnd, SW_HIDE);
                    strip_to_popup_style(hwnd, false)?;

                    let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
                    let desired_ex = (ex
                        & !((WS_EX_TRANSPARENT.0 as isize)
                            | (WS_EX_NOACTIVATE.0 as isize)
                            | (WS_EX_TOOLWINDOW.0 as isize)))
                        | (WS_EX_LAYERED.0 as isize)
                        | (WS_EX_APPWINDOW.0 as isize);
                    set_window_long_checked(hwnd, GWL_EXSTYLE.0, desired_ex)?;

                    set_desktop_owner(hwnd, None);
                    set_excluded_from_peek(hwnd, false);

                    if prev_mode == LayerMode::Topmost {
                        SetWindowPos(
                            hwnd,
                            HWND_NOTOPMOST,
                            0,
                            0,
                            0,
                            0,
                            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                        )
                        .map_err(|e| format!("SetWindowPos clear topmost failed: {e}"))?;
                    }

                    let rc = target_monitor_rect();
                    // Briefly promote to HWND_TOPMOST then HWND_NOTOPMOST so Windows reliably
                    // raises Stage above all normal windows and the taskbar even when triggered
                    // from the system tray (where Explorer holds the foreground lock).
                    SetWindowPos(
                        hwnd,
                        HWND_TOPMOST,
                        rc.left,
                        rc.top,
                        rc.right - rc.left,
                        rc.bottom - rc.top,
                        SWP_FRAMECHANGED | SWP_SHOWWINDOW,
                    )
                    .map_err(|e| format!("SetWindowPos enter stage failed: {e}"))?;

                    let _ = ShowWindow(hwnd, SW_SHOW);
                    SetWindowPos(
                        hwnd,
                        HWND_NOTOPMOST,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
                    )
                    .map_err(|e| format!("SetWindowPos clear stage topmost failed: {e}"))?;
                    let _ = BringWindowToTop(hwnd);

                    // The overlay is created with `skipTaskbar: true`, which makes tao call
                    // ITaskbarList::DeleteTab. That shell-level removal persists regardless of
                    // WS_EX_APPWINDOW, hiding Stage from the taskbar and Alt-Tab until AddTab.
                    // Best-effort: a taskbar-tab failure (e.g. Explorer restarting) is cosmetic.
                    if let Err(e) = window.set_skip_taskbar(false) {
                        eprintln!("[murmur] set_skip_taskbar(false) failed: {e}");
                    }

                    let _ = SetForegroundWindow(hwnd);
                    let _ = window.set_focus();
                    Ok(())
                }
                LayerMode::Topmost | LayerMode::Desktop if prev_mode == LayerMode::Stage => {
                    // Re-apply the overlay's skip-taskbar mark (ITaskbarList::DeleteTab).
                    // Best-effort: a taskbar-tab failure is cosmetic.
                    if let Err(e) = window.set_skip_taskbar(true) {
                        eprintln!("[murmur] set_skip_taskbar(true) failed: {e}");
                    }

                    // tao's style rewrite + ShowWindow run while still visible (a no-op show),
                    // before the hide, so they cannot undo the hide or the ex-style below.
                    window
                        .set_ignore_cursor_events(true)
                        .map_err(|e| format!("set_ignore_cursor_events(true) failed: {e}"))?;

                    // Leaving Stage: hide briefly so Explorer removes the taskbar button cleanly.
                    let _ = ShowWindow(hwnd, SW_HIDE);
                    strip_to_popup_style(hwnd, false)?;

                    let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
                    let desired_ex = (ex & !(WS_EX_APPWINDOW.0 as isize))
                        | (WS_EX_LAYERED.0 as isize)
                        | (WS_EX_TRANSPARENT.0 as isize)
                        | (WS_EX_TOOLWINDOW.0 as isize)
                        | (WS_EX_NOACTIVATE.0 as isize);
                    set_window_long_checked(hwnd, GWL_EXSTYLE.0, desired_ex)?;

                    set_excluded_from_peek(hwnd, true);

                    if mode == LayerMode::Topmost {
                        set_desktop_owner(hwnd, None);
                    }
                    resize_to_target_monitor(hwnd, mode, true)
                }
                LayerMode::Topmost => {
                    set_desktop_owner(hwnd, None);
                    SetWindowPos(
                        hwnd,
                        HWND_TOPMOST,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
                    )
                    .map_err(|e| format!("SetWindowPos topmost failed: {e}"))
                }
                LayerMode::Desktop => {
                    if prev_mode == LayerMode::Topmost {
                        SetWindowPos(
                            hwnd,
                            HWND_NOTOPMOST,
                            0,
                            0,
                            0,
                            0,
                            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                        )
                        .map_err(|e| format!("SetWindowPos clear topmost failed: {e}"))?;
                    }
                    let mut flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW;
                    let insert_after = if let Some(host) = find_desktop_host() {
                        set_desktop_owner(hwnd, Some(host));
                        match above_desktop_anchor(hwnd, host) {
                            Some(anchor) => anchor,
                            None => {
                                flags |= SWP_NOZORDER;
                                HWND::default()
                            }
                        }
                    } else {
                        set_desktop_owner(hwnd, None);
                        HWND_BOTTOM
                    };
                    SetWindowPos(hwnd, insert_after, 0, 0, 0, 0, flags)
                        .map_err(|e| format!("SetWindowPos desktop layer update failed: {e}"))
                }
            }
        }
    }

    pub fn is_fullscreen_occluded(overlay_hwnd: isize) -> bool {
        unsafe {
            if overlay_hwnd != 0
                && IsIconic(HWND(overlay_hwnd as *mut core::ffi::c_void)).as_bool()
            {
                return true;
            }
            if let Ok(state) = SHQueryUserNotificationState() {
                if state == QUNS_RUNNING_D3D_FULL_SCREEN {
                    return true;
                }
            }
            let fg = GetForegroundWindow();
            if fg.0.is_null() || fg.0 as isize == overlay_hwnd {
                return false;
            }
            if !IsWindowVisible(fg).as_bool() || IsIconic(fg).as_bool() {
                return false;
            }
            let mut class_buf = [0u16; 64];
            let len = GetClassNameW(fg, &mut class_buf) as usize;
            let class_name = String::from_utf16_lossy(&class_buf[..len]);
            if matches!(
                class_name.as_str(),
                "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
            ) {
                return false;
            }
            let mut fg_rect = RECT::default();
            if GetWindowRect(fg, &mut fg_rect).is_err() {
                return false;
            }
            let mon = target_monitor_rect();
            fg_rect.left <= mon.left
                && fg_rect.top <= mon.top
                && fg_rect.right >= mon.right
                && fg_rect.bottom >= mon.bottom
        }
    }

    pub fn cursor_ndc(overlay_hwnd: isize) -> Option<(f32, f32)> {
        unsafe {
            let mut pt = POINT::default();
            if GetCursorPos(&mut pt).is_err() {
                return None;
            }
            let mut rect = RECT::default();
            let got_rect = overlay_hwnd != 0
                && GetWindowRect(HWND(overlay_hwnd as *mut core::ffi::c_void), &mut rect).is_ok();
            if !got_rect {
                rect = target_monitor_rect();
            }
            let w = (rect.right - rect.left) as f32;
            let h = (rect.bottom - rect.top) as f32;
            if w <= 1.0 || h <= 1.0 {
                return None;
            }
            if pt.x < rect.left || pt.x > rect.right || pt.y < rect.top || pt.y > rect.bottom {
                return None;
            }
            let nx = ((pt.x - rect.left) as f32 / w) * 2.0 - 1.0;
            let ny = 1.0 - ((pt.y - rect.top) as f32 / h) * 2.0;
            Some((nx.clamp(-1.0, 1.0), ny.clamp(-1.0, 1.0)))
        }
    }
}

pub fn list_displays() -> Vec<DisplayInfo> {
    #[cfg(windows)]
    {
        win::enumerate_displays()
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

pub fn configure_overlay_window(
    window: &WebviewWindow,
    mode: LayerMode,
    display_id: Option<&str>,
) -> Result<(), String> {
    store_target_display_id(display_id);
    window
        .set_ignore_cursor_events(true)
        .map_err(|e| format!("set_ignore_cursor_events failed: {e}"))?;
    window
        .show()
        .map_err(|e| format!("show overlay window failed: {e}"))?;
    #[cfg(windows)]
    {
        let hwnd = window.hwnd().map_err(|e| format!("hwnd error: {e}"))?;
        win::apply_overlay_styles(windows::Win32::Foundation::HWND(hwnd.0), mode)?;
    }
    Ok(())
}

pub fn set_target_display(
    window: &WebviewWindow,
    display_id: Option<&str>,
    mode: LayerMode,
) -> Result<(), String> {
    store_target_display_id(display_id);
    #[cfg(windows)]
    {
        let hwnd = window.hwnd().map_err(|e| format!("hwnd error: {e}"))?;
        win::resize_to_target_monitor(windows::Win32::Foundation::HWND(hwnd.0), mode, true)?;
    }
    #[cfg(not(windows))]
    {
        let _ = (window, mode);
    }
    Ok(())
}

pub fn set_layer_mode(window: &WebviewWindow, mode: LayerMode) -> Result<(), String> {
    #[cfg(windows)]
    {
        let hwnd = window.hwnd().map_err(|e| format!("hwnd error: {e}"))?;
        win::update_layer_mode(window, windows::Win32::Foundation::HWND(hwnd.0), mode)?;
    }
    #[cfg(not(windows))]
    {
        let _ = (window, mode);
    }
    Ok(())
}

pub fn is_fullscreen_app_active(overlay_hwnd: isize) -> bool {
    #[cfg(windows)]
    {
        win::is_fullscreen_occluded(overlay_hwnd)
    }
    #[cfg(not(windows))]
    {
        let _ = overlay_hwnd;
        false
    }
}

pub fn get_cursor_ndc(overlay_hwnd: isize) -> Option<(f32, f32)> {
    #[cfg(windows)]
    {
        win::cursor_ndc(overlay_hwnd)
    }
    #[cfg(not(windows))]
    {
        let _ = overlay_hwnd;
        None
    }
}
