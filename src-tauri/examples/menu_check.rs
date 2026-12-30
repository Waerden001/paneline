//! Reads a pane's screen text on stdin and says whether PaneLine would refuse to forward a
//! message there (`approval_menu`). For checking the detector against real screens:
//!   tmux capture-pane -p -t %42 | cargo run --no-default-features --example menu_check
use std::io::Read as _;

fn main() {
    let mut screen = String::new();
    std::io::stdin().read_to_string(&mut screen).unwrap();
    match paneline_lib::tmux::protocol::approval_menu(&screen) {
        Some(menu) => println!("MENU\n{menu}"),
        None => println!("clear"),
    }
}
