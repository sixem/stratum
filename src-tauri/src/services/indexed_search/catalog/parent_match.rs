// Multi-word searches can also reach into folder names, so "pointers keys"
// finds E:\Pointers\Keys. The last word must match the item's own name and each
// earlier word must match one of its parent folders, in order. These hits form
// their own tier after every normal name match.
use std::collections::BTreeSet;

use rusqlite::{functions::FunctionFlags, types::Value, Connection};

use super::{
    query::{build_like_pattern, build_match_expression, collect_candidate_tokens},
    QueryPlan,
};

// The name half of a parent-folder search, and the words its parents must match.
pub(super) struct ParentMatchPlan {
    pub(super) name_plan: QueryPlan,
    pub(super) parent_terms: Vec<String>,
}

impl ParentMatchPlan {
    pub(super) fn from_plan(plan: &QueryPlan) -> Option<Self> {
        let (last, parents) = plan.tokens.split_last()?;
        if parents.is_empty() || parents.iter().any(|term| term.contains(['*', '?'])) {
            return None;
        }
        // The name word must narrow the catalog through the trigram index.
        // Without it, every catalog row would need a path check.
        plan.match_expression.as_ref()?;
        let mut trigrams = BTreeSet::new();
        collect_candidate_tokens(last, &mut trigrams);
        let match_expression = Some(build_match_expression(trigrams)?);
        let has_wildcards = last.contains(['*', '?']);
        Some(Self {
            name_plan: QueryPlan {
                normalized_query: plan.normalized_query.clone(),
                filters: plan.filters.clone(),
                plain_terms: (!has_wildcards).then(|| last.clone()).into_iter().collect(),
                like_patterns: vec![build_like_pattern(last)],
                match_expression,
                limit: plan.limit,
                fetch_limit: plan.fetch_limit,
                has_wildcards,
                tokens: vec![last.clone()],
            },
            parent_terms: parents.to_vec(),
        })
    }

    // Narrow a hits query built from `name_plan` to items under matching folders.
    // Call `register` on the connection first.
    pub(super) fn append_filter(&self, sql: &mut String, params: &mut Vec<Value>) {
        // SQLite's LIKE ignores ASCII case only, so it can cheaply reject paths
        // for ASCII words before the exact per-folder check runs.
        for term in self.parent_terms.iter().filter(|term| term.is_ascii()) {
            sql.push_str(" AND e.path LIKE ? ESCAPE '\\'");
            params.push(Value::from(build_like_pattern(term)));
        }
        sql.push_str(" AND stratum_parent_terms_match(e.normalized_name, e.path)");
    }

    // Provide the SQL function `append_filter` uses.
    pub(super) fn register(&self, connection: &Connection) -> Result<(), String> {
        let terms = self.parent_terms.clone();
        connection
            .create_scalar_function(
                "stratum_parent_terms_match",
                2,
                FunctionFlags::SQLITE_DETERMINISTIC,
                move |context| {
                    let name = context.get_raw(0).as_str()?;
                    let path = context.get_raw(1).as_str()?;
                    Ok(parents_match(&terms, name, path))
                },
            )
            .map_err(|error| format!("Failed to prepare parent-folder matching: {error}"))
    }
}

// Each term must appear in a later parent folder than the term before it.
// A name holding every word already matched in the name tiers, so skip it here.
fn parents_match(terms: &[String], name: &str, path: &str) -> bool {
    if terms.iter().all(|term| name.contains(term.as_str())) {
        return false;
    }
    // Catalog paths start with a drive root such as "C:\".
    let Some(relative) = path.get(3..) else {
        return false;
    };
    let mut folders = relative.trim_end_matches('\\').split('\\');
    folders.next_back(); // The item's own name.
    terms
        .iter()
        .all(|term| folders.any(|folder| folder_contains(folder, term)))
}

// Case-insensitive substring check against a lowercased term. ASCII folder
// names, the common case, are compared without allocating.
fn folder_contains(folder: &str, term: &str) -> bool {
    if !folder.is_ascii() {
        return folder.to_lowercase().contains(term);
    }
    let term = term.as_bytes();
    term.is_empty()
        || folder
            .as_bytes()
            .windows(term.len())
            .any(|window| window.eq_ignore_ascii_case(term))
}

#[cfg(test)]
#[path = "parent_match_tests.rs"]
mod page_tests;

#[cfg(test)]
mod tests {
    use super::*;

    fn terms(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| value.to_string()).collect()
    }

    #[test]
    fn earlier_words_match_parent_folders_in_order() {
        let path = r"E:\Pointers\Archive\Keys";
        assert!(parents_match(&terms(&["pointers"]), "keys", path));
        assert!(parents_match(&terms(&["point", "arch"]), "keys", path));
        assert!(!parents_match(&terms(&["arch", "point"]), "keys", path));
        // Two words cannot both use the same folder.
        assert!(!parents_match(&terms(&["point", "ers"]), "keys", path));
        assert!(parents_match(
            &terms(&["ÄRCH".to_lowercase().as_str()]),
            "x",
            r"C:\Ärchiv\x"
        ));
    }

    #[test]
    fn parent_words_never_match_the_drive_or_the_item_itself() {
        assert!(!parents_match(&terms(&["e:"]), "keys", r"E:\Keys"));
        assert!(!parents_match(
            &terms(&["keys"]),
            "keys",
            r"E:\Pointers\Keys"
        ));
        assert!(!parents_match(&terms(&["keys"]), "", r"E:\"));
    }

    #[test]
    fn names_that_hold_every_word_are_left_to_the_name_tiers() {
        assert!(!parents_match(
            &terms(&["pointers"]),
            "pointers keys",
            r"E:\Pointers\pointers keys"
        ));
    }
}
