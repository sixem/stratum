// Names that round-trip as individual Win32 path components.
use std::path::{Component, Path};

pub(crate) fn has_unsupported_component(path: &Path) -> bool {
    path.components().any(|part| match part {
        Component::Normal(name) => name.to_str().is_none_or(|name| !plain_component(name)),
        _ => false,
    })
}

pub(crate) fn has_ambiguous_trailing_space(path: &str) -> bool {
    // Classic Win32 paths can lose a final ASCII space. Verbatim paths and
    // ordinary Unicode whitespace identify the exact filename.
    path.ends_with(' ') && !path.starts_with(r"\\?\")
}

pub(crate) fn plain_component(name: &str) -> bool {
    // Do not emit paths whose name Win32 may round-trip to a different entry.
    !name.is_empty()
        && !name.ends_with(['.', ' '])
        && !name.contains(['\\', '/', ':', '<', '>', '"', '|', '?', '*'])
        && !name.chars().any(|character| character <= '\u{1f}')
        && !dos_device_name(name)
}

fn dos_device_name(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end_matches(' ');
    if ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"]
        .iter()
        .any(|device| stem.eq_ignore_ascii_case(device))
    {
        return true;
    }
    stem.split_at_checked(3).is_some_and(|(prefix, number)| {
        (prefix.eq_ignore_ascii_case("COM") || prefix.eq_ignore_ascii_case("LPT"))
            && matches!(
                number,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
    })
}
