use std::path::PathBuf;

use super::{ThumbJob, ThumbQueue, ThumbView};
use crate::domain::media::thumbs::{ThumbFormat, ThumbKind, ThumbOptions};

fn request(scope: super::ThumbScope, signature: &str) -> super::Requester {
    super::Requester {
        scope,
        path: "image".into(),
        key: format!("key-{signature}"),
        signature: signature.into(),
    }
}

fn job(id: &str) -> ThumbJob {
    ThumbJob {
        id: id.into(),
        path: PathBuf::new(),
        thumb_path: PathBuf::new(),
        options: ThumbOptions {
            size: 64,
            quality: 80,
            format: ThumbFormat::Webp,
            allow_videos: false,
            allow_svgs: false,
            dark_svg_previews: false,
            cache_mb: 1,
        },
        kind: ThumbKind::Image,
    }
}

#[test]
fn drops_only_jobs_without_a_live_view() {
    let mut queue = ThumbQueue::default();
    let main = queue.open_scope(ThumbView::Main);
    let bottom = queue.open_scope(ThumbView::Bottom);
    let gallery = queue.open_scope(ThumbView::Gallery);

    assert!(queue.enqueue(request(main, ""), job("main")));
    assert!(queue.enqueue(request(main, ""), job("shared")));
    assert!(!queue.enqueue(request(bottom, ""), job("shared")));
    assert!(queue.enqueue(request(gallery, ""), job("gallery")));

    queue.close_scope(main);
    assert_eq!(queue.items[0].id, "gallery");
    assert_eq!(queue.items[1].id, "shared");
    assert_eq!(queue.items.len(), 2);

    queue.close_scope(bottom);
    assert_eq!(queue.items.len(), 1);
    assert_eq!(queue.items[0].id, "gallery");
}

#[test]
fn stale_requests_and_closes_cannot_replace_a_new_visit() {
    let mut queue = ThumbQueue::default();
    let old = queue.open_scope(ThumbView::Main);
    assert!(queue.enqueue(request(old, ""), job("revisited")));
    let current = queue.open_scope(ThumbView::Main);

    queue.close_scope(old);
    assert!(!queue.enqueue(request(old, ""), job("stale")));
    assert!(queue.enqueue(request(current, ""), job("revisited")));
    assert_eq!(queue.items.len(), 1);
}

#[test]
fn running_job_remains_deduplicated_until_it_finishes() {
    let mut queue = ThumbQueue::default();
    let main = queue.open_scope(ThumbView::Main);
    assert!(queue.enqueue(request(main, ""), job("running")));
    let running = queue.items.pop_front().unwrap();

    queue.close_scope(main);
    let bottom = queue.open_scope(ThumbView::Bottom);
    assert!(!queue.enqueue(request(bottom, ""), job("running")));
    assert!(queue.items.is_empty());

    queue.finish(&running);
    assert!(queue.enqueue(request(bottom, ""), job("running")));
}

#[test]
fn closing_indexed_search_keeps_jobs_needed_by_the_gallery() {
    let mut queue = ThumbQueue::default();
    let indexed = queue.open_scope(ThumbView::Indexed);
    let gallery = queue.open_scope(ThumbView::Gallery);
    assert!(queue.enqueue(request(indexed, ""), job("indexed-only")));
    assert!(queue.enqueue(request(indexed, ""), job("shared")));
    assert!(!queue.enqueue(request(gallery, ""), job("shared")));
    queue.close_scope(indexed);
    assert_eq!(queue.items.len(), 1);
    assert_eq!(queue.items[0].id, "shared");
}

#[test]
fn one_render_answers_current_grid_and_search_requests() {
    for closed in [None, Some(ThumbView::Main), Some(ThumbView::Indexed)] {
        let mut queue = ThumbQueue::default();
        let main = queue.open_scope(ThumbView::Main);
        let indexed = queue.open_scope(ThumbView::Indexed);
        assert!(queue.enqueue(request(main, "grid"), job("image")));
        let running = queue.items.pop_front().unwrap();
        assert!(!queue.enqueue(request(indexed, "search"), job("image")));
        if let Some(view) = closed {
            queue.close_scope(match view {
                ThumbView::Main => main,
                _ => indexed,
            });
            queue.open_scope(view);
        }
        let actual: Vec<_> = queue
            .finish(&running)
            .into_iter()
            .map(|r| {
                assert_eq!(r.key, format!("key-{}", r.signature));
                r.signature
            })
            .collect();
        let expected = match closed {
            Some(ThumbView::Main) => vec!["search"],
            Some(_) => vec!["grid"],
            None => vec!["grid", "search"],
        };
        assert_eq!(actual, expected);
        assert!(queue.items.is_empty());
    }
}
