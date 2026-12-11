// Process error mode. By default Windows shows a blocking message box when a program
// can't find a DLL or a drive has no disk. Stratum probes external tools and PATH
// folders in the background, so those boxes would appear with no context. With this
// mode set, the failures come back as ordinary errors, and child processes inherit it.
use windows::Win32::System::Diagnostics::Debug::{
    SetErrorMode, SEM_FAILCRITICALERRORS, SEM_NOOPENFILEERRORBOX,
};

pub(crate) fn suppress_error_boxes() {
    unsafe {
        SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOOPENFILEERRORBOX);
    }
}
