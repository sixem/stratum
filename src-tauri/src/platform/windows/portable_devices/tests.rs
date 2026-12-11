use super::*;
use crate::platform::windows::com::StaComGuard;

#[test]
fn recognizes_portable_device_ids() {
    let phone = r"::{20D04FE0-3AEA-1069-A2D8-08002B30309D}\\?\usb#vid_04e8&pid_6860&ms_comp_mtp&samsung_android#9&f6a6d45&2&0000#{6ac27878-a6fa-4155-ba85-f98f491d4f33}";
    assert!(is_device_id(phone));
    assert!(is_device_id(&phone.to_ascii_lowercase()));
    assert!(!is_device_id(r"C:\"));
    assert!(!is_device_id(
        r"::{20D04FE0-3AEA-1069-A2D8-08002B30309D}\C:\"
    ));
    assert!(!is_device_id(&format!(r"{phone}\SID-{{10001,,1}}")));
}

// Needs a phone connected in File Transfer mode and unlocked. Run with:
// cargo test lists_a_connected_phone -- --ignored --nocapture
#[test]
#[ignore = "needs a phone connected in File Transfer mode"]
fn lists_a_connected_phone() {
    let _com = StaComGuard::new().unwrap();
    let devices = list_devices().unwrap();
    println!("{devices:?}");
    let phone = devices.first().expect("a connected phone");
    let device = DeviceRef {
        id: phone.id.clone(),
        name: phone.name.clone(),
    };
    let root = list_folder(&device, "/").unwrap();
    let storage = root
        .entries
        .iter()
        .find(|entry| entry.is_dir)
        .expect("unlocked storage");
    println!("storage {}", storage.path);
    let started = std::time::Instant::now();
    let camera = format!("{}/DCIM/Camera", storage.path);
    let listing = list_folder(&device, &camera).unwrap();
    println!(
        "{} entries in {:?}, {} omitted",
        listing.entries.len(),
        started.elapsed(),
        listing.omitted_entries
    );
    for entry in listing.entries.iter().take(3) {
        println!("  {} {:?} {:?}", entry.name, entry.size, entry.modified);
    }
    // A fresh walk (no remembered folders) finds the same folder.
    item_cache::forget_device(&device.id);
    let started = std::time::Instant::now();
    let again = list_folder(&device, &camera).unwrap();
    println!("cold walk {:?}", started.elapsed());
    assert_eq!(again.entries.len(), listing.entries.len());

    let file = listing.entries.iter().find(|entry| !entry.is_dir).unwrap();
    let selected = selection(&device, std::slice::from_ref(&file.path)).unwrap();
    let prepared = crate::platform::drag::prepare_shell_item_drag(&selected).unwrap();
    prepared.data_object().unwrap();

    assert_eq!(
        list_folder(&device, &format!("{}/No such folder", storage.path))
            .err()
            .as_deref(),
        Some(FOLDER_MISSING)
    );
    let moved = DeviceRef {
        id: "stale".into(),
        name: phone.name.clone(),
    };
    assert_eq!(list_folder(&moved, "/").unwrap().device_id, phone.id);
}

// Copies a phone photo to the Windows clipboard the way the Copy command
// does, then pastes it through Stratum's own clipboard staging, which reads
// the file from the phone. Leaves the clipboard empty. Run with:
// cargo test copies_phone_items_through_the_clipboard -- --ignored --nocapture
#[test]
#[ignore = "needs a phone connected in File Transfer mode"]
fn copies_phone_items_through_the_clipboard() {
    use crate::platform::windows::dragdrop::{stage_clipboard_files, IncomingDrops};
    use windows::Win32::System::Ole::{OleSetClipboard, OleUninitialize};

    let _com = StaComGuard::new().unwrap();
    let phone = list_devices()
        .unwrap()
        .into_iter()
        .next()
        .expect("a connected phone");
    let device = DeviceRef {
        id: phone.id,
        name: phone.name,
    };
    let storage = list_folder(&device, "/")
        .unwrap()
        .entries
        .into_iter()
        .find(|entry| entry.is_dir)
        .unwrap();
    let camera = list_folder(&device, &format!("{}/DCIM/Camera", storage.path)).unwrap();
    let photo = camera
        .entries
        .iter()
        .filter(|entry| !entry.is_dir && entry.name.ends_with(".jpg"))
        .min_by_key(|entry| entry.size.unwrap_or(u64::MAX))
        .unwrap();
    let selected = selection(&device, std::slice::from_ref(&photo.path)).unwrap();
    let prepared = crate::platform::drag::prepare_shell_item_drag(&selected).unwrap();
    publish_to_clipboard(&prepared).unwrap();

    let clipboard = crate::services::clipboard::get_file_clipboard().unwrap();
    assert!(clipboard.virtual_files, "Paste should see the phone items");

    let drops = IncomingDrops::default();
    drops.subscribe("main");
    let desktop = unsafe { windows::Win32::UI::WindowsAndMessaging::GetDesktopWindow() };
    // Clipboard history can hold the clipboard open for a moment after a copy.
    let mut attempt = 0;
    let staged = loop {
        match stage_clipboard_files(&drops, "main", Some(desktop)) {
            Err(error) if error.contains("OpenClipboard") && attempt < 20 => {
                attempt += 1;
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            result => {
                break result
                    .unwrap()
                    .expect("the clipboard should hold the phone photo")
            }
        }
    };
    assert_eq!(staged.paths.len(), 1);
    let copied = std::fs::metadata(&staged.paths[0]).unwrap();
    println!(
        "{} -> {} ({} bytes)",
        photo.path,
        staged.paths[0],
        copied.len()
    );
    assert!(staged.paths[0].ends_with(&photo.name));
    assert_eq!(Some(copied.len()), photo.size);
    drops.release("main", staged.stage);

    unsafe {
        let _ = OleSetClipboard(None);
        OleUninitialize();
    }
}
