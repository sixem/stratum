// SFTP v3 permission checks for files and folders being moved between servers.
use super::super::wire::{put_string, Attrs, Error, Fields, Reply, Request, Result, Wire};

#[derive(Clone, Copy)]
pub(super) struct MoveMode(u32);

impl MoveMode {
    pub(super) fn matches(self, attrs: &Attrs) -> bool {
        attrs.mode == Some(self.0)
    }

    pub(super) fn from_source(attrs: &Attrs) -> std::result::Result<Self, String> {
        let mode = attrs
            .mode
            .ok_or("The source server did not report permissions.")?;
        if !matches!(attrs.kind(), 0o040000 | 0o100000) {
            return Err("Only regular files and folders can be moved.".into());
        }
        // Recreating a set-ID executable under a different owner can grant privileges.
        if mode & 0o4000 != 0 || (attrs.kind() == 0o100000 && mode & 0o2000 != 0) {
            return Err("Cannot move an item with set-ID privileges to another host.".into());
        }
        Ok(Self(mode))
    }

    pub(super) fn attributes(self, payload: &mut Vec<u8>) {
        payload.extend_from_slice(&4u32.to_be_bytes()); // SSH_FILEXFER_ATTR_PERMISSIONS
        payload.extend_from_slice(&(self.0 & 0o7777).to_be_bytes());
    }

    // Files use their exclusive open handle. Directories live inside a private
    // workspace and receive their final modes after their children are complete.
    pub(super) async fn apply(self, wire: &mut Wire, entry: &[u8]) -> Result<()> {
        let (stat, setstat) = if self.0 & 0o170000 == 0o040000 {
            (Request::Lstat, Request::Setstat)
        } else {
            (Request::Fstat, Request::Fsetstat)
        };
        let read_mode = |packet: &[u8]| -> Result<u32> {
            let attrs = Fields(packet).attrs()?;
            let mode = attrs.mode.ok_or_else(|| {
                Error::Request("The destination server did not report permissions.".into())
            })?;
            if attrs.kind() != self.0 & 0o170000 {
                return Err(Error::Request(
                    "The staged destination changed type.".into(),
                ));
            }
            Ok(mode & 0o7777)
        };
        let expected = self.0 & 0o7777;
        let current = wire.path_request(stat, entry, Reply::Attrs).await?;
        if read_mode(&current)? == expected {
            return Ok(());
        }
        // Creation was subject to the server's umask. Set the exact bits, then
        // check again because some servers acknowledge chmod without applying it.
        let mut payload = Vec::new();
        put_string(&mut payload, entry);
        self.attributes(&mut payload);
        wire.request(setstat, &payload, Reply::Status).await?;
        let current = wire.path_request(stat, entry, Reply::Attrs).await?;
        if read_mode(&current)? != expected {
            return Err(Error::Request(format!(
                "The destination could not preserve mode {expected:04o}."
            )));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creation_supplies_only_posix_permission_bits_and_refuses_set_id_programs() {
        for mode in [0o100600, 0o100755, 0o100660, 0o042750, 0o041777] {
            let attrs = Attrs {
                mode: Some(mode),
                size: None,
                accessed: None,
                modified: None,
            };
            let mut bytes = Vec::new();
            MoveMode::from_source(&attrs)
                .unwrap()
                .attributes(&mut bytes);
            assert_eq!(&bytes[..4], &4u32.to_be_bytes());
            assert_eq!(&bytes[4..], &(mode & 0o7777).to_be_bytes());
        }
        for mode in [None, Some(0o104755), Some(0o102755)] {
            assert!(MoveMode::from_source(&Attrs {
                mode,
                size: None,
                accessed: None,
                modified: None
            })
            .is_err());
        }
    }
}
