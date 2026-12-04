// Follow-up passes after the Recycle Bin refuses a root. Refusing one root stops
// the Shell's whole batch, so the roots it never reached are recycled again in a
// new pass, and only the refused roots are offered for a permanent delete.
use super::super::delete_discovery::DeleteDiscoveryPlan;
use super::ShellDeleteReport;

// Narrow the discovered plan to the roots of the next pass, keeping their counts.
pub(super) fn discovery_for(plan: &DeleteDiscoveryPlan, paths: &[String]) -> DeleteDiscoveryPlan {
    let roots: Vec<_> = plan
        .roots
        .iter()
        .filter(|root| paths.contains(&root.path))
        .cloned()
        .collect();
    DeleteDiscoveryPlan {
        item_count: roots.iter().map(|root| root.item_count).sum(),
        byte_count: roots.iter().map(|root| root.byte_count).sum(),
        roots,
    }
}

// Fold a follow-up pass into the report of the passes before it.
pub(super) fn merge_pass(
    report: &mut ShellDeleteReport,
    pass: ShellDeleteReport,
    tried: &[String],
) {
    report.removed_roots.extend(pass.removed_roots);
    report.completed_paths.extend(pass.completed_paths);
    report.recycled_items.extend(pass.recycled_items);
    report.remaining_paths.extend(pass.remaining_paths);
    report.failures.extend(pass.failures);
    report.cancelled |= pass.cancelled;
    report.stopped_for_identity |= pass.stopped_for_identity;
    report.retry_paths = pass.retry_paths;
    // Each pass must settle at least one root, or retrying could repeat forever.
    if report.retry_paths.len() >= tried.len() {
        give_up_on_retries(report);
    }
}

// Roots still waiting when retrying stops are reported like any unfinished root.
pub(super) fn give_up_on_retries(report: &mut ShellDeleteReport) {
    for root in std::mem::take(&mut report.retry_paths) {
        report
            .failures
            .push(format!("{root}: Delete did not complete"));
        report.remaining_paths.push(root);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::filesystem::transfer::delete_discovery::DeleteDiscoveryRoot;

    fn paths(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    #[test]
    fn retry_discovery_keeps_only_the_next_roots_and_their_counts() {
        let root = |path: &str, item_count| DeleteDiscoveryRoot {
            path: path.into(),
            item_count,
            byte_count: item_count as u64 * 10,
        };
        let plan = DeleteDiscoveryPlan {
            roots: vec![root("a", 1), root("b", 2), root("c", 3)],
            item_count: 6,
            byte_count: 60,
        };
        let next = discovery_for(&plan, &paths(&["a", "c"]));
        assert_eq!(next.roots.len(), 2);
        assert_eq!((next.item_count, next.byte_count), (4, 40));
    }

    #[test]
    fn a_follow_up_pass_adds_its_results_and_keeps_retrying() {
        // The first pass recycled "a", was refused at "b" and never reached "c" or "d".
        let mut report = ShellDeleteReport {
            completed_paths: paths(&["a"]),
            remaining_paths: paths(&["b"]),
            failures: paths(&["b: refused"]),
            retry_paths: paths(&["c", "d"]),
            ..Default::default()
        };
        let tried = std::mem::take(&mut report.retry_paths);
        let pass = ShellDeleteReport {
            completed_paths: paths(&["c"]),
            retry_paths: paths(&["d"]),
            ..Default::default()
        };
        merge_pass(&mut report, pass, &tried);
        assert_eq!(report.completed_paths, paths(&["a", "c"]));
        assert_eq!(report.remaining_paths, paths(&["b"]));
        assert_eq!(report.retry_paths, paths(&["d"]));
    }

    #[test]
    fn a_pass_that_settles_nothing_stops_retrying() {
        let mut report = ShellDeleteReport::default();
        let tried = paths(&["c", "d"]);
        let pass = ShellDeleteReport {
            retry_paths: tried.clone(),
            ..Default::default()
        };
        merge_pass(&mut report, pass, &tried);
        assert!(report.retry_paths.is_empty());
        assert_eq!(report.remaining_paths, tried);
        assert_eq!(
            report.failures,
            paths(&["c: Delete did not complete", "d: Delete did not complete"])
        );
    }
}
