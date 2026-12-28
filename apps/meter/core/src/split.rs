//! Splits a payment into whole dollars that add up to it.

/// Cents as whole dollars, the way the screen shows them.
pub fn dollars(cents: u64) -> u64 {
    (cents + 50) / 100
}

/// Each part's share of whole dollars. The dollars that rounding down leaves go to the parts that
/// lost the most by it.
pub fn split(whole: u64, parts: &[f64]) -> Vec<u64> {
    let sum: f64 = parts.iter().sum();
    if sum <= 0.0 {
        return vec![0; parts.len()];
    }
    let exact: Vec<f64> = parts.iter().map(|part| part / sum * whole as f64).collect();
    let mut shares: Vec<u64> = exact.iter().map(|share| share.floor() as u64).collect();
    let mut order: Vec<usize> = (0..parts.len()).filter(|&i| parts[i] > 0.0).collect();
    order.sort_by(|&a, &b| {
        exact[b]
            .fract()
            .total_cmp(&exact[a].fract())
            .then(a.cmp(&b))
    });
    let left = whole.saturating_sub(shares.iter().sum());
    for &part in order.iter().cycle().take(left as usize) {
        shares[part] += 1;
    }
    shares
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_parts_add_up_to_the_payment() {
        assert_eq!(split(100, &[150.0, 50.0]), [75, 25]);
        assert_eq!(split(20, &[10.0, 30.0]), [5, 15]);
        assert_eq!(split(100, &[1.0, 1.0, 1.0]), [34, 33, 33]);
        assert_eq!(split(20, &[1.0, 2.0]), [7, 13]);
        assert_eq!(split(1, &[0.0, 0.0001, 0.0]), [0, 1, 0]);
        assert_eq!(split(1, &[0.0, 0.0]), [0, 0]);
        // The payments themselves: $100.49 and $20.02 are $121 together, and $99.50 and $19.99 $119.
        assert_eq!(split(dollars(12_051), &[10_049.0, 2_002.0]), [101, 20]);
        assert_eq!(split(dollars(11_949), &[9_950.0, 1_999.0]), [99, 20]);
        assert_eq!(split(120, &[10_000.0, 2_000.0]), [100, 20]);
        let mut seed = 7u64;
        for count in 1..200 {
            let mut next = || {
                seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
                (seed >> 40) as f64 / 1000.0
            };
            let parts: Vec<f64> = (0..count).map(|_| next()).collect();
            let whole = next() as u64 / 100;
            assert_eq!(split(whole, &parts).iter().sum::<u64>(), whole);
        }
    }
}
