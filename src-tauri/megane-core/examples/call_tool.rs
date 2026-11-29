//! 道具を1つ呼んで、結果の JSON を出す（調査・不具合の再現用）。
//!   cargo run -q -p megane-core --example call_tool -- <root> <道具の名前> '<入力の JSON>'
//! 例: call_tool ../tana call_hierarchy '{"name":"in_path","direction":"incoming","depth":1}'
use megane_core::{default_registry, Context};

fn main() {
    let mut args = std::env::args().skip(1);
    let (Some(root), Some(tool)) = (args.next(), args.next()) else {
        eprintln!("使い方: call_tool <root> <道具の名前> '<入力の JSON>'");
        std::process::exit(2);
    };
    let input: serde_json::Value =
        serde_json::from_str(&args.next().unwrap_or_else(|| "{}".into()))
            .expect("入力が JSON でない");
    match default_registry().call(&Context::new(root.into()), &tool, &input) {
        Ok(v) => println!("{}", serde_json::to_string_pretty(&v).unwrap()),
        Err(e) => {
            eprintln!("{}: {}", e.code, e.message);
            std::process::exit(1);
        }
    }
}
