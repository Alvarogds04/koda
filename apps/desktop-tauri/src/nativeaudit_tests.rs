use super::expected;

#[test]
fn contract_uses_runtime_scale_for_each_view() {
    for scale in [1.0, 1.25, 2.0] {
        for (view, logical) in [
            // K3-15 T10a: ONE native window, CANVAS_MAX 760x540 plus its air (geometry::ISLAND_WINDOW)
            ("compact", (792.0, 580.0)),
            ("overview", (792.0, 580.0)),
            ("chat", (792.0, 580.0)),
        ] {
            assert_eq!(
                expected(view, scale, (1048.0 * scale) as i32),
                (
                    (logical.0 * scale).round() as i32,
                    (logical.1 * scale).round() as i32
                )
            );
        }
    }
}
