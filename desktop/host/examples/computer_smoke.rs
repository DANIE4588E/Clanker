//! Smoke test for the computer module without the app: arms a session, observes the foreground
//! window (with a screenshot), prints timing and the first lines, and reads state.
//! Run with `cargo run --example computer_smoke -p clanker-host`.

use std::time::Instant;

fn main() {
    let computer = clanker_host::computer::Computer::new();
    println!("status: {}", computer.status());
    computer.arm(true);
    for i in 0..5 {
        let shot_wanted = i == 2 || i == 4;
        let t = Instant::now();
        match computer.observe(shot_wanted, 1280, 70) {
            Ok(obs) => {
                let ms = t.elapsed().as_millis();
                let listing = obs["listing"].as_str().unwrap_or("");
                let app = &obs["app"];
                let shot = obs["screenshot"]["jpeg"].as_str().map(|s| s.len()).unwrap_or(0);
                println!(
                    "observe #{i}: {ms} ms, app {:?} ({}), {} elements, screenshot base64 {} chars, secure={}",
                    app["title"], app["process"], obs["elements"], shot, obs["secureDesktop"]
                );
                for line in listing.lines().take(14) {
                    println!("  {line}");
                }
                if listing.lines().count() > 14 {
                    println!("  … {} more lines", listing.lines().count() - 14);
                }
            }
            Err(e) => println!("observe #{i} failed: {e}"),
        }
    }
    let state = computer.state(0, false);
    println!(
        "state: armed={} caption={:?} frameSeq={}",
        state["armed"], state["caption"], state["frameSeq"]
    );
    computer.arm(false);
    println!("disarmed: {}", computer.state(0, false)["armed"]);
}
