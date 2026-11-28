// Windows のリリースビルドで余計なコンソールを出さない
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    megane_lib::run()
}
