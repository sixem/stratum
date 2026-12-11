// Display paths name a folder on a portable device by the names Windows shows,
// starting at the device: "/" is the device itself and "/Internal storage/DCIM"
// a folder on it. The Shell identifies device objects by opaque IDs that cannot
// be parsed back into items, so the app keeps these readable paths in tabs and
// history, and the backend resolves them one name at a time.

const MAX_PATH_LEN: usize = 8192;
const INVALID_PATH: &str = "The phone folder path is invalid.";

/// Splits a display path into folder names. "/" has no names.
pub(crate) fn segments(path: &str) -> Result<Vec<&str>, String> {
    if !path.starts_with('/') || path.len() > MAX_PATH_LEN || path.contains('\0') {
        return Err(INVALID_PATH.into());
    }
    let names: Vec<&str> = path.split('/').filter(|name| !name.is_empty()).collect();
    if names.iter().any(|name| !is_valid_name(name)) {
        return Err(INVALID_PATH.into());
    }
    Ok(names)
}

/// Rebuilds a display path from folder names, so "/a//b/" becomes "/a/b".
pub(crate) fn from_segments(names: &[&str]) -> String {
    format!("/{}", names.join("/"))
}

pub(crate) fn child(parent: &str, name: &str) -> String {
    if parent == "/" {
        format!("/{name}")
    } else {
        format!("{parent}/{name}")
    }
}

/// Names that cannot appear in a display path. Android and MTP don't allow a
/// "/" in names, so an item with one is left out of listings.
pub(crate) fn is_valid_name(name: &str) -> bool {
    !name.is_empty() && name != "." && name != ".." && !name.contains(['/', '\0'])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_and_normalizes_display_paths() {
        assert_eq!(segments("/").unwrap(), Vec::<&str>::new());
        assert_eq!(
            segments("/Internal storage//DCIM/").unwrap(),
            vec!["Internal storage", "DCIM"]
        );
        assert_eq!(
            from_segments(&segments("/Internal storage//DCIM/").unwrap()),
            "/Internal storage/DCIM"
        );
        assert_eq!(from_segments(&[]), "/");
    }

    #[test]
    fn rejects_relative_and_traversing_paths() {
        assert!(segments("Internal storage").is_err());
        assert!(segments("/Internal storage/../x").is_err());
        assert!(segments("/a/./b").is_err());
        assert!(segments("/a\0b").is_err());
    }

    #[test]
    fn joins_child_names() {
        assert_eq!(child("/", "Internal storage"), "/Internal storage");
        assert_eq!(child("/Internal storage", "DCIM"), "/Internal storage/DCIM");
        assert!(!is_valid_name("a/b"));
        assert!(is_valid_name("photo .jpg"));
    }
}
