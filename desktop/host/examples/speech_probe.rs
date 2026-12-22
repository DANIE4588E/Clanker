//! Quick check that the host can open the microphone and buffer audio: records ~1.5 s and prints
//! the poll results. Run with `cargo run --example speech_probe -p clanker-host`.

use std::time::Duration;

fn main() {
    let dir = std::env::temp_dir().join("clanker-speech-probe");
    let speech = clanker_host::speech::Speech::new(&dir);
    println!("status: {}", serde_json::to_string(&speech.status()).unwrap_or_default());
    if let Err(e) = speech.record_start() {
        println!("record_start failed: {e}");
        return;
    }
    let mut since = 0usize;
    for i in 0..8 {
        std::thread::sleep(Duration::from_millis(200));
        let r = speech.poll(since);
        since = r.total;
        println!("poll {i}: total {} samples, level {:.4}, recording {}, error {:?}", r.total, r.level, r.recording, r.error);
        if !r.recording {
            break;
        }
    }
    speech.record_stop();
    let r = speech.poll(since);
    println!("after stop: total {} samples, recording {}, error {:?}", r.total, r.recording, r.error);
    speech.record_cancel();
}
