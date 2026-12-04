// Count real wire requests and change the fixture's directory entry while its SFTP handle is open.
use super::*;
use crate::services::remotes::{transfer::download_file, wire::Request};
use std::{
    cell::Cell,
    env, fs,
    io::{Read, Seek, SeekFrom, Write},
    path::PathBuf,
};

#[test]
#[ignore = "requires the disposable SFTP fixture and its local folder"]
fn whole_download_uses_one_handle_and_rechecks_the_source_before_publication() {
    tauri::async_runtime::block_on(async {
        let host = env::var("STRATUM_SFTP_TEST_HOST").unwrap();
        let folder = env::var("STRATUM_SFTP_TEST_FOLDER").unwrap();
        let name = uuid::Uuid::new_v4().to_string();
        let remote = format!("{folder}/{name}/source");
        let root = PathBuf::from(env::var_os("STRATUM_SFTP_TEST_LOCAL_FOLDER").unwrap()).join(name);
        let out = root.join("out");
        fs::create_dir_all(&out).unwrap();
        let source = root.join("source");
        let size = 64 * 1024 * 1024;
        let mut fixture = fs::File::create_new(&source).unwrap();
        fixture.set_len(size).unwrap();
        fixture.seek(SeekFrom::End(-4)).unwrap();
        fixture.write_all(b"tail").unwrap();
        drop(fixture);

        let remotes = Remotes::default();
        let profile = "download-window";
        let id = remotes
            .connect(profile, &host, &folder, Arc::new(|_| {}))
            .await
            .unwrap()
            .session_id;
        let session = remotes.current(profile, Some(id)).unwrap();
        let counts = async || {
            let wire = session.wire.lock().await;
            [
                Request::Open,
                Request::Close,
                Request::Lstat,
                Request::Fstat,
                Request::Read,
            ]
            .map(|kind| wire.request_counts()[kind as usize])
        };
        for open_copy in [false, true] {
            let before = counts().await;
            let last = Cell::new(0);
            let mut progress = |done, total| {
                assert_eq!(total, size);
                assert!(done - last.replace(done) <= WINDOW_BYTES as u64);
            };
            let target = if open_copy {
                let path = out.join("open-copy");
                let mut output = tokio::fs::File::create_new(&path).await.unwrap();
                download_to(
                    &remotes,
                    profile,
                    id,
                    &remote,
                    &mut output,
                    ModifiedTime::IfAvailable,
                    || Ok(()),
                    |done, total, _| progress(done, total),
                )
                .await
                .unwrap();
                path
            } else {
                download_file(
                    &remotes,
                    profile,
                    id,
                    &remote,
                    &out,
                    None,
                    &mut || Ok(()),
                    &mut progress,
                )
                .await
                .unwrap()
            };
            let after = counts().await;
            let delta: [usize; 5] = std::array::from_fn(|n| after[n] - before[n]);
            assert_eq!(&delta[..4], &[1, 1, 2, 2]);
            assert!(delta[4] >= (size / super::super::CHUNK as u64) as usize);
            assert_eq!(last.get(), size);
            let mut output = fs::File::open(&target).unwrap();
            assert_eq!(output.metadata().unwrap().len(), size);
            output.seek(SeekFrom::End(-4)).unwrap();
            let mut tail = [0; 4];
            output.read_exact(&mut tail).unwrap();
            assert_eq!(&tail, b"tail");
            drop(output);
            fs::remove_file(target).unwrap();
        }
        let before = counts().await;
        let partial = out.join("open-copy");
        let mut output = tokio::fs::File::create_new(&partial).await.unwrap();
        let written = Cell::new(0);
        let cancelled = download_to(
            &remotes,
            profile,
            id,
            &remote,
            &mut output,
            ModifiedTime::IfAvailable,
            || {
                if written.get() == 0 {
                    Ok(())
                } else {
                    Err("Cancelled".into())
                }
            },
            |done, _, _| written.set(done),
        )
        .await;
        assert_eq!(cancelled.unwrap_err(), "Cancelled");
        assert_eq!(written.get(), WINDOW_BYTES as u64);
        assert_eq!(counts().await[1] - before[1], 1);
        drop(output);
        fs::remove_file(partial).unwrap();
        fs::write(&source, b"").unwrap();
        let before = counts().await;
        let empty = download_file(
            &remotes,
            profile,
            id,
            &remote,
            &out,
            None,
            &mut || Ok(()),
            &mut |done, total| assert_eq!((done, total), (0, 0)),
        )
        .await
        .unwrap();
        assert_eq!(fs::metadata(&empty).unwrap().len(), 0);
        assert_eq!(counts().await[4], before[4]);
        fs::remove_file(empty).unwrap();
        fs::write(&source, b"original").unwrap();
        for replace_name in [false, true] {
            let before = counts().await;
            let result = download_file(
                &remotes,
                profile,
                id,
                &remote,
                &out,
                None,
                &mut || Ok(()),
                &mut |done, total| {
                    if done == total {
                        if replace_name {
                            fs::rename(&source, root.join("previous")).unwrap();
                        }
                        fs::write(
                            &source,
                            if replace_name {
                                &b"replacement"[..]
                            } else {
                                b"edited"
                            },
                        )
                        .unwrap();
                    }
                },
            )
            .await;
            assert!(result.unwrap_err().contains("changed"));
            assert_eq!(fs::read_dir(&out).unwrap().count(), 0);
            assert_eq!(counts().await[1] - before[1], 1);
        }
        remotes.disconnect(profile).await;
        fs::remove_dir_all(root).unwrap();
    });
}
