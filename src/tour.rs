// Held–Karp with a fixed start and end. Each bit represents one intermediate stop.
pub fn order(cost: &[Vec<u64>]) -> Option<Vec<usize>> {
    let end = cost.len() - 1;
    let full = (1 << (end - 1)) - 1;
    let mut best = vec![vec![(u64::MAX, 0); end]; full + 1];
    best[0][0] = (0, 0);
    for mask in 0..full {
        for at in 0..end {
            if best[mask][at].0 == u64::MAX {
                continue;
            }
            for next in 1..end {
                let bit = 1 << (next - 1);
                if mask & bit != 0 {
                    continue;
                }
                let total = best[mask][at].0.saturating_add(cost[at][next]);
                let slot = &mut best[mask | bit][next];
                if total < slot.0 {
                    *slot = (total, at);
                }
            }
        }
    }
    let (total, mut at) = (0..end)
        .map(|i| (best[full][i].0.saturating_add(cost[i][end]), i))
        .min()?;
    if total == u64::MAX {
        return None;
    }
    let mut reversed = vec![end];
    let mut mask = full;
    while at != 0 {
        reversed.push(at);
        let prev = best[mask][at].1;
        mask ^= 1 << (at - 1);
        at = prev;
    }
    reversed.push(0);
    reversed.reverse();
    Some(reversed)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn solves_directed_open_trip() {
        let costs = vec![
            vec![0, 9, 2, 8],
            vec![8, 0, 7, 1],
            vec![6, 2, 0, 9],
            vec![9; 4],
        ];
        assert_eq!(order(&costs), Some(vec![0, 2, 1, 3]));
        assert!(order(&[vec![0, u64::MAX], vec![1, 0]]).is_none());
    }
}
