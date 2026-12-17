//! "Open with": the apps that can open a file, as Explorer's Open with menu lists them, and opening
//! the file in one of them. Windows only; elsewhere there are none to list, and a file opens in its
//! default app (`/local/open`).

use serde::Serialize;

/// An app that can open a file. `id` names it for `open_in` (for a desktop app, its program's path).
#[derive(Serialize, Clone, Debug)]
pub struct Handler {
    pub id: String,
    pub name: String,
    /// A PNG data URL of its icon, when there is one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    /// The app the system opens the file in by default.
    #[serde(rename = "default")]
    pub is_default: bool,
}

#[cfg(windows)]
mod imp {
    use std::collections::HashMap;
    use std::path::Path;
    use std::sync::{Mutex, OnceLock};

    use base64::Engine;
    use windows::core::{HSTRING, PCWSTR, PWSTR};
    use windows::Win32::Graphics::Gdi::{DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HGDIOBJ};
    use windows::Win32::System::Com::{CoInitializeEx, CoTaskMemFree, CoUninitialize, IDataObject, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};
    use windows::Win32::UI::Shell::{
        AssocQueryStringW, IAssocHandler, IShellItem, SHAssocEnumHandlers, SHCreateItemFromParsingName, SHDefExtractIconW, SHLoadIndirectString, SHOpenWithDialog,
        ASSOCF_INIT_IGNOREUNKNOWN, ASSOCF_NOTRUNCATE, ASSOCSTR, ASSOCSTR_EXECUTABLE, ASSOCSTR_FRIENDLYAPPNAME, ASSOC_FILTER_RECOMMENDED, BHID_DataObject, OAIF_ALLOW_REGISTRATION,
        OAIF_EXEC, OPENASINFO,
    };
    use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, HICON, ICONINFO};

    use super::Handler;

    /// Runs `f` on a thread of its own in a single-threaded COM apartment, as the shell's objects
    /// want: a pooled thread may already be in the multithreaded one, where handing a file to an
    /// app fails ("The parameter is incorrect").
    pub fn on_sta<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> T {
        std::thread::spawn(move || {
            let _com = Com::init();
            f()
        })
        .join()
        .expect("open with thread panicked")
    }

    /// COM for the calling thread, for as long as this lives.
    struct Com(bool);
    impl Com {
        fn init() -> Self {
            Com(unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) }.is_ok())
        }
    }
    impl Drop for Com {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    /// Takes a string the shell allocated, freeing it.
    unsafe fn take(p: PWSTR) -> String {
        if p.is_null() {
            return String::new();
        }
        let s = unsafe { p.to_string() }.unwrap_or_default();
        unsafe { CoTaskMemFree(Some(p.0 as *const _)) };
        s
    }

    fn extension(path: &Path) -> Option<String> {
        path.extension().map(|e| format!(".{}", e.to_string_lossy()))
    }

    fn assoc(ext: &str, what: ASSOCSTR) -> String {
        let ext = HSTRING::from(ext);
        let mut buf = vec![0u16; 1024];
        let mut len = buf.len() as u32;
        let hr = unsafe {
            AssocQueryStringW(ASSOCF_INIT_IGNOREUNKNOWN | ASSOCF_NOTRUNCATE, what, &ext, PCWSTR::null(), Some(PWSTR(buf.as_mut_ptr())), &mut len)
        };
        if hr.is_err() {
            return String::new();
        }
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..end])
    }

    /// Icons by where they're from, as extracting one takes a few milliseconds.
    fn icons() -> &'static Mutex<HashMap<String, Option<String>>> {
        static ICONS: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();
        ICONS.get_or_init(Default::default)
    }

    fn png_url(bytes: &[u8]) -> String {
        format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
    }

    /// An icon file's icon as a PNG, or a Store app's logo (an indirect "@{...}" string naming it).
    fn icon_at(location: &str, index: i32) -> Option<String> {
        let key = format!("{location},{index}");
        if let Some(hit) = icons().lock().ok()?.get(&key) {
            return hit.clone();
        }
        let icon = if location.starts_with('@') {
            let mut buf = vec![0u16; 1024];
            unsafe { SHLoadIndirectString(&HSTRING::from(location), &mut buf, None) }.ok().and_then(|_| {
                let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
                let path = String::from_utf16_lossy(&buf[..end]);
                std::fs::read(&path).ok().map(|bytes| png_url(&bytes))
            })
        } else {
            extract(location, index)
        };
        if let Ok(mut cache) = icons().lock() {
            cache.insert(key, icon.clone());
        }
        icon
    }

    fn extract(file: &str, index: i32) -> Option<String> {
        const SIZE: u32 = 32;
        let mut large = HICON::default();
        let hr = unsafe { SHDefExtractIconW(&HSTRING::from(file), index, 0, Some(&mut large), None, SIZE) };
        if hr.is_err() || large.is_invalid() {
            return None;
        }
        let png = unsafe { icon_png(large) };
        let _ = unsafe { DestroyIcon(large) };
        png
    }

    /// An icon's pixels, with their transparency, as a PNG data URL.
    unsafe fn icon_png(icon: HICON) -> Option<String> {
        let mut info = ICONINFO::default();
        unsafe { GetIconInfo(icon, &mut info) }.ok()?;
        let result = (|| {
            if info.hbmColor.is_invalid() {
                return None;
            }
            let mut bm = BITMAP::default();
            if unsafe { GetObjectW(HGDIOBJ(info.hbmColor.0), std::mem::size_of::<BITMAP>() as i32, Some(&mut bm as *mut _ as *mut _)) } == 0 {
                return None;
            }
            let (w, h) = (bm.bmWidth, bm.bmHeight);
            if w <= 0 || h <= 0 || w > 512 || h > 512 {
                return None;
            }
            let mut bmi = BITMAPINFO::default();
            bmi.bmiHeader = BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                // Negative: rows top to bottom.
                biHeight: -h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            };
            let mut px = vec![0u8; (w * h * 4) as usize];
            let dc = unsafe { GetDC(None) };
            let lines = unsafe { GetDIBits(dc, info.hbmColor, 0, h as u32, Some(px.as_mut_ptr() as *mut _), &mut bmi, DIB_RGB_COLORS) };
            unsafe { ReleaseDC(None, dc) };
            if lines == 0 {
                return None;
            }
            // Old icons have no alpha channel, only a mask: they show solid.
            let has_alpha = px.chunks_exact(4).any(|p| p[3] != 0);
            for p in px.chunks_exact_mut(4) {
                p.swap(0, 2);
                if !has_alpha {
                    p[3] = 255;
                }
            }
            let mut out = Vec::new();
            image::RgbaImage::from_raw(w as u32, h as u32, px)?
                .write_to(&mut std::io::Cursor::new(&mut out), image::ImageFormat::Png)
                .ok()?;
            Some(png_url(&out))
        })();
        unsafe {
            if !info.hbmColor.is_invalid() {
                let _ = DeleteObject(HGDIOBJ(info.hbmColor.0));
            }
            if !info.hbmMask.is_invalid() {
                let _ = DeleteObject(HGDIOBJ(info.hbmMask.0));
            }
        }
        result
    }

    /// The recommended apps for a file's type, as (id, handler), in the system's order.
    fn enumerate(ext: &str) -> Vec<(String, IAssocHandler)> {
        let Ok(list) = (unsafe { SHAssocEnumHandlers(&HSTRING::from(ext), ASSOC_FILTER_RECOMMENDED) }) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        loop {
            let mut slot = [None];
            let mut fetched = 0u32;
            if unsafe { list.Next(&mut slot, Some(&mut fetched)) }.is_err() || fetched == 0 {
                break;
            }
            let Some(handler) = slot[0].take() else { break };
            let id = unsafe { handler.GetName().map(|p| take(p)) }.unwrap_or_default();
            if !id.is_empty() {
                out.push((id, handler));
            }
            if out.len() >= 40 {
                break;
            }
        }
        out
    }

    fn handlers_here(path: &Path) -> Vec<Handler> {
        let Some(ext) = extension(path) else { return Vec::new() };
        let default_exe = assoc(&ext, ASSOCSTR_EXECUTABLE).to_lowercase();
        let default_name = assoc(&ext, ASSOCSTR_FRIENDLYAPPNAME).to_lowercase();
        let mut seen = std::collections::HashSet::new();
        let mut out: Vec<Handler> = enumerate(&ext)
            .into_iter()
            .filter(|(id, _)| seen.insert(id.to_lowercase()))
            .map(|(id, h)| {
                let name = unsafe { h.GetUIName().map(|p| take(p)) }.unwrap_or_default();
                let mut loc = PWSTR::null();
                let mut index = 0;
                let icon = unsafe { h.GetIconLocation(&mut loc, &mut index) }
                    .ok()
                    .map(|_| unsafe { take(loc) })
                    .filter(|l| !l.is_empty())
                    .and_then(|l| icon_at(&l, index));
                let is_default =
                    (!default_exe.is_empty() && id.to_lowercase() == default_exe) || (!default_name.is_empty() && name.to_lowercase() == default_name);
                Handler { name: if name.is_empty() { id.clone() } else { name }, id, icon, is_default }
            })
            .collect();
        // One default at most, first.
        let mut found = false;
        for h in out.iter_mut() {
            if h.is_default && found {
                h.is_default = false;
            }
            found |= h.is_default;
        }
        out.sort_by_key(|h| !h.is_default);
        out
    }

    pub fn handlers(path: &Path) -> Vec<Handler> {
        let path = path.to_path_buf();
        on_sta(move || handlers_here(&path))
    }

    pub fn open_in(path: &Path, id: &str) -> Result<(), String> {
        let (path, id) = (path.to_path_buf(), id.to_string());
        on_sta(move || open_here(&path, &id))
    }

    /// Windows' own "Open with" dialog, which can also make the choice the default. Returns when it closes.
    pub fn choose(path: &Path) -> Result<(), String> {
        let path = path.to_path_buf();
        on_sta(move || choose_here(&path))
    }

    /// The path as the shell parses one: backslashes only ("C:/a" from a file:// URI fails).
    fn shell_path(path: &Path) -> HSTRING {
        HSTRING::from(path.to_string_lossy().replace('/', "\\"))
    }

    fn open_here(path: &Path, id: &str) -> Result<(), String> {
        let ext = extension(path).ok_or("The file has no type to find apps for.")?;
        let handler = enumerate(&ext)
            .into_iter()
            .find(|(h, _)| h.eq_ignore_ascii_case(id))
            .map(|(_, h)| h)
            .ok_or("That app can't open this kind of file any more.")?;
        unsafe {
            let item: IShellItem = SHCreateItemFromParsingName(&shell_path(path), None).map_err(|e| format!("Couldn't find {}: {}", path.display(), e.message()))?;
            let data: IDataObject = item.BindToHandler(None, &BHID_DataObject).map_err(|e| format!("Couldn't hand the file over: {}", e.message()))?;
            handler.Invoke(&data).map_err(|e| format!("Couldn't start the app: {}", e.message()))
        }
    }

    fn choose_here(path: &Path) -> Result<(), String> {
        let file = shell_path(path);
        let info = OPENASINFO { pcszFile: PCWSTR(file.as_ptr()), pcszClass: PCWSTR::null(), oaifInFlags: OAIF_EXEC | OAIF_ALLOW_REGISTRATION };
        // Backing out of the dialog is an error to Windows, and nothing to report.
        let _ = unsafe { SHOpenWithDialog(None, &info) };
        Ok(())
    }

    /// Explorer, with the file selected.
    pub fn reveal(path: &Path) -> Result<(), String> {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer.exe")
            .raw_arg(format!("/select,\"{}\"", path.to_string_lossy().replace('/', "\\")))
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
}

#[cfg(not(windows))]
mod imp {
    use std::path::Path;

    use super::Handler;

    pub fn handlers(_path: &Path) -> Vec<Handler> {
        Vec::new()
    }

    pub fn open_in(_path: &Path, _id: &str) -> Result<(), String> {
        Err("Choosing an app is only available on Windows.".into())
    }

    pub fn choose(path: &Path) -> Result<(), String> {
        open::that_detached(path).map_err(|e| e.to_string())
    }

    pub fn reveal(path: &Path) -> Result<(), String> {
        open::that_detached(path.parent().unwrap_or(path)).map_err(|e| e.to_string())
    }
}

pub use imp::{choose, handlers, open_in, reveal};
