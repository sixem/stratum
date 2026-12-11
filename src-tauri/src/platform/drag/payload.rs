// Prepare Shell identifiers on a worker and publish the complete file selection to OLE.
use crate::platform::windows::{com::StaComGuard, file_drop::write_dropfiles};
use std::{collections::HashSet, path::Path, ptr::NonNull};
use windows::core::PCWSTR;
use windows::Win32::System::Com::{
    CoTaskMemFree, IDataObject, DVASPECT_CONTENT, FORMATETC, STGMEDIUM, STGMEDIUM_0, TYMED_HGLOBAL,
};
use windows::Win32::System::Ole::{ReleaseStgMedium, CF_HDROP};
use windows::Win32::UI::Shell::{
    BHID_DataObject, Common::ITEMIDLIST, ILClone, SHCreateDataObject,
    SHCreateShellItemArrayFromIDLists, SHParseDisplayName,
};

struct OwnedPidl(NonNull<ITEMIDLIST>);

// A fully qualified PIDL is an immutable byte buffer in COM task memory.
// Its allocation has no COM interface or apartment affinity.
unsafe impl Send for OwnedPidl {}

impl Drop for OwnedPidl {
    fn drop(&mut self) {
        unsafe { CoTaskMemFree(Some(self.0.as_ptr().cast())) }
    }
}

pub(crate) struct PreparedDrag {
    // File paths for file-list targets. Empty for items without paths, such
    // as files on a phone, which are offered only as Shell items.
    paths: Vec<String>,
    pidls: Vec<OwnedPidl>,
    // Items Stratum treats as read-only (a phone) may only be copied by the drop target.
    copy_only: bool,
}

/// Prepares Shell items that have no file paths from their absolute ID lists.
pub(crate) fn prepare_shell_item_drag(id_lists: &[Box<[u8]>]) -> Result<PreparedDrag, String> {
    let pidls = id_lists
        .iter()
        .map(|bytes| {
            // ILClone reads the list's own size prefixes and copies it into
            // COM task memory, which OwnedPidl frees.
            let copy = unsafe { ILClone(bytes.as_ptr().cast::<ITEMIDLIST>()) };
            NonNull::new(copy)
                .map(OwnedPidl)
                .ok_or_else(|| "Windows couldn't prepare the selected items.".to_string())
        })
        .collect::<Result<Vec<_>, _>>()?;
    if pidls.is_empty() {
        return Err("No files selected to drag.".into());
    }
    Ok(PreparedDrag {
        paths: Vec::new(),
        pidls,
        copy_only: true,
    })
}

pub(crate) fn prepare_drag(paths: Vec<String>) -> Result<PreparedDrag, String> {
    let _com = StaComGuard::new()?;
    let mut seen = HashSet::new();
    let mut selected = Vec::new();
    let mut pidls = Vec::new();
    for path in paths {
        if !Path::new(&path).is_absolute() || path.contains('\0') {
            return Err(format!("Cannot drag an invalid file path: {path}"));
        }
        if !seen.insert(path.clone()) {
            continue;
        }
        let wide: Vec<_> = path.encode_utf16().chain(Some(0)).collect();
        let mut pidl = std::ptr::null_mut();
        unsafe { SHParseDisplayName(PCWSTR(wide.as_ptr()), None, &mut pidl, 0, None) }.ok();
        if let Some(pidl) = NonNull::new(pidl) {
            pidls.push(OwnedPidl(pidl));
        } else {
            // A real item can be outside the Shell parser's namespace (e.g. an
            // extended path). File-list consumers can still receive it unchanged.
            std::fs::symlink_metadata(&path).map_err(|err| format!("Cannot drag {path}: {err}"))?;
        }
        selected.push(path);
    }
    if selected.is_empty() {
        return Err("No files selected to drag.".into());
    }
    Ok(PreparedDrag {
        paths: selected,
        pidls,
        copy_only: false,
    })
}

impl PreparedDrag {
    pub(crate) fn copy_only(&self) -> bool {
        self.copy_only
    }

    pub(crate) fn data_object(&self) -> Result<IDataObject, String> {
        let shell_only = self.paths.is_empty();
        let shell_data = if shell_only || self.pidls.len() == self.paths.len() {
            let ptrs: Vec<_> = self
                .pidls
                .iter()
                .map(|p| p.0.as_ptr().cast_const())
                .collect();
            // This API accepts absolute PIDLs, including items from different parents.
            unsafe {
                SHCreateShellItemArrayFromIDLists(&ptrs)
                    .and_then(|items| items.BindToHandler(None, &BHID_DataObject))
            }
            .ok()
        } else {
            None
        };
        if shell_only {
            // The Shell's data object carries the item list and file contents.
            return shell_data.ok_or_else(|| "Windows couldn't prepare the selected items.".into());
        }
        let data: IDataObject = match shell_data {
            Some(data) => data,
            None => unsafe { SHCreateDataObject(None, None, None::<&IDataObject>) }
                .map_err(|err| err.to_string())?,
        };
        // File-list-only targets (including non-Shell apps) get every path in
        // selection order even if the Shell couldn't parse one of the entries.
        let format = FORMATETC {
            cfFormat: CF_HDROP.0,
            dwAspect: DVASPECT_CONTENT.0,
            lindex: -1,
            tymed: TYMED_HGLOBAL.0 as u32,
            ..Default::default()
        };
        let mut medium = STGMEDIUM {
            tymed: TYMED_HGLOBAL.0 as u32,
            u: STGMEDIUM_0 {
                hGlobal: write_dropfiles(&self.paths)?,
            },
            ..Default::default()
        };
        if let Err(err) = unsafe { data.SetData(&format, &medium, true) } {
            unsafe { ReleaseStgMedium(&mut medium) };
            return Err(err.to_string());
        }
        Ok(data)
    }
}
