// Only combine differently spelled drop targets when the destination uses case-insensitive lookup.
use std::{collections::HashMap, io, path::Path};

#[cfg(windows)]
fn case_sensitive(directory: &Path) -> io::Result<bool> {
    use std::{
        fs::File,
        mem::size_of_val,
        os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
        ptr::null_mut,
    };
    use windows::Win32::System::SystemServices::{
        FILE_CASE_SENSITIVE_SEARCH, FILE_CS_FLAG_CASE_SENSITIVE_DIR,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        FileCaseSensitiveInfo, GetFileInformationByHandleEx, GetVolumeInformationByHandleW,
        FILE_FLAG_BACKUP_SEMANTICS, FILE_READ_ATTRIBUTES,
    };
    let file = File::options()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(directory)?;
    let handle = file.as_raw_handle() as isize;
    // FILE_CASE_SENSITIVE_INFO contains a single ULONG Flags.
    let mut flags = 0u32;
    if unsafe {
        GetFileInformationByHandleEx(
            handle,
            FileCaseSensitiveInfo,
            (&mut flags as *mut u32).cast(),
            size_of_val(&flags) as u32,
        )
    } != 0
    {
        return Ok(flags & FILE_CS_FLAG_CASE_SENSITIVE_DIR != 0);
    }
    if unsafe {
        GetVolumeInformationByHandleW(
            handle,
            null_mut(),
            0,
            null_mut(),
            null_mut(),
            &mut flags,
            null_mut(),
            0,
        )
    } != 0
        && flags & FILE_CASE_SENSITIVE_SEARCH == 0
    {
        return Ok(false);
    }
    // Some remote filesystems, including WSL, omit both flags. Ask the actual
    // directory using a private file that Windows removes when the handle closes.
    use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_DELETE_ON_CLOSE;
    let name = format!(".stratum-case-{}", uuid::Uuid::new_v4());
    let probe = File::options()
        .write(true)
        .create_new(true)
        .custom_flags(FILE_FLAG_DELETE_ON_CLOSE)
        .open(directory.join(&name))?;
    std::fs::symlink_metadata(directory.join(&name))?;
    let alias = File::options()
        .access_mode(0)
        .open(directory.join(name.to_ascii_uppercase()));
    match alias {
        Ok(alias) => {
            let id = crate::domain::filesystem::file_identity::file_id;
            Ok(id(&probe)? != id(&alias)?)
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(true),
        Err(error) => Err(error),
    }
}

#[cfg(windows)]
pub(crate) fn equivalent(
    directory: &Path,
    names: Vec<String>,
) -> io::Result<HashMap<String, String>> {
    use windows_sys::Win32::Globalization::{CompareStringOrdinal, CSTR_EQUAL};
    let mut aliases = HashMap::new();
    let mut spellings = HashMap::new();
    let case_variants = names.iter().any(|name| {
        spellings
            .insert(name.to_uppercase(), name)
            .is_some_and(|prior| prior != name)
    });
    if !case_variants || case_sensitive(directory)? {
        return Ok(aliases);
    }
    let mut names: Vec<_> = names
        .into_iter()
        .map(|name| (name.encode_utf16().collect::<Vec<_>>(), name))
        .collect();
    let compare = |left: &[u16], right: &[u16]| {
        // Explicit lengths make the ordinal comparison independent of terminators and locale.
        let order = unsafe {
            CompareStringOrdinal(
                left.as_ptr(),
                left.len() as i32,
                right.as_ptr(),
                right.len() as i32,
                1,
            )
        };
        if order == 0 {
            left.cmp(right)
        } else {
            order.cmp(&CSTR_EQUAL)
        }
    };
    names.sort_by(|a, b| compare(&a.0, &b.0));
    for group in names.chunk_by(|a, b| compare(&a.0, &b.0).is_eq()) {
        for (_, alias) in &group[1..] {
            aliases.insert(alias.clone(), group[0].1.clone());
        }
    }
    Ok(aliases)
}

#[cfg(not(windows))]
pub(crate) fn equivalent(
    _directory: &Path,
    _names: Vec<String>,
) -> io::Result<HashMap<String, String>> {
    Ok(HashMap::new())
}

#[cfg(all(test, windows))]
#[test]
fn grouping_matches_filesystem_case_lookup() {
    use std::{env, fs, path::PathBuf};
    let parents = std::iter::once(env::temp_dir())
        .chain(env::var_os("STRATUM_TEST_CASE_SENSITIVE_PARENT").map(PathBuf::from));
    for parent in parents {
        let folder = parent.join(format!("stratum-drop-names-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("Résumé"), b"file").unwrap();
        let insensitive = folder.join("résumé").exists();
        let result = equivalent(
            &folder,
            ["Résumé", "résumé", "other"].map(str::to_owned).into(),
        );
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
        fs::remove_dir_all(folder).unwrap();
        let aliases = result.unwrap();
        assert_eq!(
            aliases.get("résumé").map(String::as_str),
            insensitive.then_some("Résumé")
        );
        assert!(!aliases.contains_key("other"));
    }
}
