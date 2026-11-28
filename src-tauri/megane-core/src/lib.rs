//! megane-core: Megane の GUI に依存しない中核。
//!
//! GUI（Tauri）と `megane mcp` は同じこのクレートを使うので、同じ入力に同じ結果を返す
//! （DESIGN §1.1, NFR-09）。M-0 では道具層の骨格・パスの検査・`list_files`・状態ストアの骨格を持つ。

pub mod agent;
pub mod citations;
pub mod exclusion;
pub mod fence;
pub mod files;
pub mod git;
pub mod handoff;
pub mod lang;
pub mod notes;
pub mod paths;
pub mod relations;
pub mod store;
pub mod symbols;
pub mod syntax;
pub mod text;
pub mod tools;
pub mod trust;

pub use tools::{default_registry, Context, Group, Registry, ToolError};
