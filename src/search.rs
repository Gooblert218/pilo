use super::Place;
use std::collections::BTreeMap;

pub struct Index {
    places: Vec<Place>,
    terms: BTreeMap<String, Vec<usize>>,
}

fn tokens(text: &str) -> impl Iterator<Item = String> + '_ {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(|word| match word.to_lowercase().as_str() {
            "street" => "st".into(),
            "avenue" => "ave".into(),
            "road" => "rd".into(),
            "boulevard" => "blvd".into(),
            "drive" => "dr".into(),
            "northeast" => "ne".into(),
            "northwest" => "nw".into(),
            "southeast" => "se".into(),
            "southwest" => "sw".into(),
            other => other.into(),
        })
}

impl Index {
    pub fn new(places: Vec<Place>) -> Self {
        let mut terms: BTreeMap<String, Vec<usize>> = BTreeMap::new();
        for (id, Place(name, detail, _)) in places.iter().enumerate() {
            for term in tokens(name).chain(tokens(detail)) {
                terms.entry(term).or_default().push(id);
            }
        }
        Self { places, terms }
    }

    pub fn find(&self, query: &str) -> Vec<&Place> {
        let words: Vec<_> = tokens(query).take(12).collect();
        let mut matches = vec![0; self.places.len()];
        for (i, word) in words.iter().enumerate() {
            for (term, ids) in self.terms.range(word.clone()..) {
                if !term.starts_with(word) {
                    break;
                }
                for &id in ids {
                    if matches[id] == i {
                        matches[id] += 1;
                    }
                }
            }
        }
        let needle = query.trim().to_lowercase();
        let mut results: Vec<_> = self
            .places
            .iter()
            .zip(matches)
            .filter_map(|(place, count)| (count > 0 && count == words.len()).then_some(place))
            .collect();
        results.sort_by_cached_key(|place| {
            let name = place.0.to_lowercase();
            (name != needle, !name.starts_with(&needle), name.len(), name)
        });
        results.truncate(10);
        results
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_all_prefixes_across_fields() {
        let idx = Index::new(vec![Place(
            "Pizza".into(),
            "19 Main Street".into(),
            [0.; 2],
        )]);
        assert_eq!(idx.find("19 mai st").len(), 1);
        assert_eq!(idx.find("PIZ main").len(), 1);
        assert!(idx.find("19 west").is_empty());
        assert!(idx.find("").is_empty());
    }
}
