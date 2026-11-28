//! 構文層の道具の速さを測る: cargo run --release -p megane-core --example bench_syntax -- <root> <symbol-name>
use megane_core::{default_registry, Context};
use serde_json::json;
use std::time::Instant;

fn main() {
    let mut args = std::env::args().skip(1);
    let root = args.next().expect("root");
    let name = args.next().expect("symbol name");
    let reg = default_registry();
    let ctx = Context::new(root.into());
    for (label, tool, input) in [
        (
            "search_symbols (cold)",
            "search_symbols",
            json!({"query": name}),
        ),
        (
            "search_symbols (warm)",
            "search_symbols",
            json!({"query": name}),
        ),
        (
            "call_hierarchy incoming d=2",
            "call_hierarchy",
            json!({"name": name, "direction": "incoming", "depth": 2}),
        ),
        ("find_references", "find_references", json!({"name": name})),
    ] {
        let t = Instant::now();
        let out = reg.call(&ctx, tool, &input).unwrap();
        let n = out
            .get("total")
            .or(out.get("nodes").map(|_| &out["omitted"]))
            .cloned();
        println!(
            "{label}: {} ms  total/omitted={n:?} nodes={}",
            t.elapsed().as_millis(),
            out.get("nodes").map_or(0, |v| v.as_array().unwrap().len())
        );
    }
}
