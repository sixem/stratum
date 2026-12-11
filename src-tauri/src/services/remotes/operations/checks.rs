// Name validation and the checked SFTP requests every mutation builds on.
// Each check re-reads the server so a stale selection is refused, not acted on.
use super::SelectedEntry;
use crate::services::remotes::{
    browse,
    wire::{self, put_string, Attrs, Error, Fields, Reply, Request, Wire},
};

pub(super) fn child(parent: &str, name: &str) -> Result<String, String> {
    browse::check_path(parent, false).map_err(|e| e.message().to_owned())?;
    if name.is_empty() || name == "." || name == ".." || name.contains(['/', '\0']) {
        return Err("Enter a valid remote name without slashes.".into());
    }
    let path = format!("{}/{name}", parent.trim_end_matches('/'));
    browse::check_path(&path, false).map_err(|e| e.message().to_owned())?;
    Ok(path)
}

pub(super) async fn checked_parent(wire: &mut Wire, parent: &str) -> wire::Result<()> {
    if browse::canonical(wire, parent).await? != parent {
        return Err(Error::Request(
            "The remote folder changed. Refresh and try again.".into(),
        ));
    }
    Ok(())
}

pub(super) async fn lstat(wire: &mut Wire, path: &str) -> wire::Result<Attrs> {
    let packet = wire
        .path_request(Request::Lstat, path.as_bytes(), Reply::Attrs)
        .await?;
    Fields(&packet).attrs()
}

pub(in crate::services::remotes) fn same_entry(expected: &SelectedEntry, attrs: &Attrs) -> bool {
    let kind = if expected.is_symlink {
        0o120000
    } else if expected.is_dir {
        0o040000
    } else {
        0o100000
    };
    attrs.kind() == kind
        && expected.size.is_none_or(|size| attrs.size == Some(size))
        && expected
            .modified
            .is_none_or(|time| attrs.modified == Some(time))
}

pub(super) async fn check_entry(
    wire: &mut Wire,
    path: &str,
    expected: &SelectedEntry,
) -> wire::Result<()> {
    if !same_entry(expected, &lstat(wire, path).await?) {
        return Err(Error::Request(
            "The remote item changed. Refresh and try again.".into(),
        ));
    }
    Ok(())
}

pub(super) async fn rename(wire: &mut Wire, from: &str, to: &str) -> wire::Result<()> {
    let mut payload = Vec::new();
    put_string(&mut payload, from.as_bytes());
    put_string(&mut payload, to.as_bytes());
    wire.request(Request::Rename, &payload, Reply::Status)
        .await?;
    Ok(())
}

pub(super) async fn mkdir(wire: &mut Wire, path: &str, private: bool) -> wire::Result<()> {
    let mut payload = Vec::new();
    put_string(&mut payload, path.as_bytes());
    if private {
        payload.extend_from_slice(&4u32.to_be_bytes()); // SSH_FILEXFER_ATTR_PERMISSIONS
        payload.extend_from_slice(&0o700u32.to_be_bytes());
    } else {
        payload.extend_from_slice(&0u32.to_be_bytes());
    }
    wire.request(Request::Mkdir, &payload, Reply::Status)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::child;

    #[test]
    fn remote_names_preserve_spaces_and_reject_path_traversal() {
        assert_eq!(child("/srv", " a ").unwrap(), "/srv/ a ");
        assert_eq!(child("/", "a\\b").unwrap(), "/a\\b");
        for name in ["", ".", "..", "a/b", "bad\0name"] {
            assert!(child("/srv", name).is_err());
        }
    }
}
