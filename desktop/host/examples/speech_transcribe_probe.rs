//! Loads the installed Parakeet model through the host's speech module and transcribes two seconds
//! of silence, to prove the ONNX engine loads and runs on this machine. Run with
//! `cargo run --release --example speech_transcribe_probe -p clanker-host` (release loads faster).

use std::path::PathBuf;

use base64::Engine as _;

fn silent_wav(seconds: u32) -> Vec<u8> {
    let samples = 16_000u32 * seconds;
    let data = vec![0u8; samples as usize * 2];
    let mut out = Vec::new();
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&((36 + data.len()) as u32).to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&16_000u32.to_le_bytes());
    out.extend_from_slice(&32_000u32.to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(&data);
    out
}

fn main() {
    let data_dir = std::env::var_os("CLANKER_DATA_DIR").map(PathBuf::from).unwrap_or_else(|| {
        let appdata = std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or_default();
        appdata.join("com.danie4588e.clanker").join("dev")
    });
    println!("using data dir {}", data_dir.display());
    let speech = clanker_host::speech::Speech::new(&data_dir);
    println!("status: {}", serde_json::to_string(&speech.status()).unwrap_or_default());
    let wav = base64::engine::general_purpose::STANDARD.encode(silent_wav(2));
    match speech.transcribe(&wav, "parakeet-tdt-0.6b-v3", Some("en"), None) {
        Ok(r) => println!("transcribed silence: {:?} in {} ms for {} ms of audio", r.text, r.ms, r.audio_ms),
        Err(e) => println!("transcribe failed: {e}"),
    }
}
