//! On-device dictation for the desktop: microphone capture (cpal) and local speech models
//! (transcribe-rs ONNX for Parakeet TDT 0.6B v3, and our own ONNX engine for Nemotron Labs
//! Unified ASR 0.6B). Everything stays on this computer.
//!
//! The page drives the recording: `record_start` arms the microphone, `record_poll` hands back
//! PCM16 at 16 kHz from a sample offset (the same poll API the phone's Expo module exposes), and
//! `transcribe` turns a WAV made from those samples into text. Slicing and insertion live in TS
//! so both platforms share them.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine as _;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde::Serialize;
use tokio::io::AsyncWriteExt;

use transcribe_rs::onnx::parakeet::{ParakeetModel, ParakeetParams};
use transcribe_rs::onnx::Quantization;

use crate::nemotron::{self, NemotronModel};

pub const SAMPLE_RATE: u32 = 16_000;
/// How long a loaded speech model stays in memory unused: hundreds of megabytes, a few seconds to load.
const KEEP_MODEL: Duration = Duration::from_secs(5 * 60);
const MAX_RECORD_MS: usize = 10 * 60 * 1000;
const MAX_SAMPLES: usize = (SAMPLE_RATE as usize / 1000) * MAX_RECORD_MS;

struct ModelFile {
    path: &'static str,
    size: u64,
}

#[derive(Clone, Copy, PartialEq)]
enum EngineKind {
    Parakeet,
    Nemotron,
}

struct DesktopModel {
    id: &'static str,
    kind: EngineKind,
    repo: &'static str,
    files: &'static [ModelFile],
}

enum Engine {
    Parakeet(ParakeetModel),
    Nemotron(NemotronModel),
}

/// What `install` can fetch. Kept in step with `src/lib/speech/models.ts` (desktop section).
const MODELS: &[DesktopModel] = &[
    DesktopModel {
        id: "parakeet-tdt-0.6b-v3",
        kind: EngineKind::Parakeet,
        repo: "istupakov/parakeet-tdt-0.6b-v3-onnx",
        files: &[
            ModelFile { path: "encoder-model.int8.onnx", size: 620 * 1024 * 1024 },
            ModelFile { path: "decoder_joint-model.int8.onnx", size: 14 * 1024 * 1024 },
            ModelFile { path: "nemo128.onnx", size: 1 * 1024 * 1024 },
            ModelFile { path: "vocab.txt", size: 96 * 1024 },
        ],
    },
    DesktopModel {
        id: "nemotron-labs-unified-asr-0.6b",
        kind: EngineKind::Nemotron,
        repo: "onashia/nemotron-labs-unified-asr-0.6b-webgpu",
        files: &[
            ModelFile { path: "encoder-model.q4.onnx", size: 374_187_608 },
            ModelFile { path: "decoder_joint-model.int8.onnx", size: 12_938_242 },
            ModelFile { path: "preprocessor.onnx", size: 136_430 },
            ModelFile { path: "vocab.txt", size: 42_928 },
        ],
    },
];

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadInfo {
    /// "downloading", "done" or "error".
    pub status: String,
    pub received: u64,
    pub total: u64,
    pub error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelStatus {
    pub id: String,
    pub installed: bool,
    pub size_bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub download: Option<DownloadInfo>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechStatus {
    pub supported: bool,
    pub recording: bool,
    pub models: Vec<ModelStatus>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PollResult {
    pub pcm: String,
    pub total: usize,
    pub level: f32,
    pub recording: bool,
    pub error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscribeResult {
    pub text: String,
    pub ms: u64,
    pub audio_ms: u64,
}

struct Capture {
    recording: bool,
    pcm: Vec<i16>,
    level: f32,
    error: Option<String>,
    stop: Option<std::sync::mpsc::Sender<()>>,
    thread: Option<std::thread::JoinHandle<()>>,
    generation: u64,
}

impl Default for Capture {
    fn default() -> Self {
        Capture {
            recording: false,
            pcm: Vec::new(),
            level: 0.0,
            error: None,
            stop: None,
            thread: None,
            generation: 0,
        }
    }
}

pub struct Speech {
    models_dir: PathBuf,
    capture: Mutex<Capture>,
    downloads: Mutex<HashMap<String, DownloadInfo>>,
    engines: Mutex<HashMap<String, Engine>>,
    /// Transcriptions so far, for telling whether the models have been idle since one.
    uses: AtomicU64,
    client: reqwest::Client,
}

/// ONNX Runtime's DirectML provider loads `DirectML.dll` from beside the executable. Cargo's
/// copy step can leave a 0-byte placeholder (Developer Mode off, or cache on another drive), so
/// put the real DLL from ort's download cache by the executable, or at least on PATH.
#[cfg(windows)]
fn ensure_runtime_dlls() {
    use std::sync::Once;
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let Ok(exe) = std::env::current_exe() else { return };
        let Some(dir) = exe.parent() else { return };
        let dest = dir.join("DirectML.dll");
        let big = |p: &std::path::Path| std::fs::metadata(p).map(|m| m.len() > 1024 * 1024).unwrap_or(false);
        if big(&dest) {
            return;
        }
        let Some(local) = std::env::var_os("LOCALAPPDATA") else { return };
        let root = std::path::PathBuf::from(local).join("ort.pyke.io").join("dfbin");
        let Ok(arches) = std::fs::read_dir(&root) else { return };
        for arch in arches.flatten() {
            let Ok(hashes) = std::fs::read_dir(arch.path()) else { continue };
            for hash in hashes.flatten() {
                let src = hash.path().join("DirectML.dll");
                if !big(&src) {
                    continue;
                }
                let _ = std::fs::remove_file(&dest);
                if std::fs::copy(&src, &dest).is_ok() {
                    return;
                }
                // Can't write beside the exe (e.g. an installed copy): make it findable on PATH.
                let path = std::env::var_os("PATH").unwrap_or_default();
                let joined = std::env::join_paths(std::iter::once(hash.path()).chain(std::env::split_paths(&path)));
                if let Ok(joined) = joined {
                    std::env::set_var("PATH", joined);
                }
                return;
            }
        }
    });
}

#[cfg(not(windows))]
fn ensure_runtime_dlls() {}

impl Speech {
    pub fn new(data_dir: &std::path::Path) -> Arc<Self> {
        ensure_runtime_dlls();
        Arc::new(Speech {
            models_dir: data_dir.join("speech-models"),
            capture: Mutex::new(Capture::default()),
            downloads: Mutex::new(HashMap::new()),
            engines: Mutex::new(HashMap::new()),
            uses: AtomicU64::new(0),
            client: reqwest::Client::builder().timeout(Duration::from_secs(60 * 30)).build().unwrap_or_default(),
        })
    }

    fn model_dir(&self, id: &str) -> PathBuf {
        self.models_dir.join(id)
    }

    fn installed(&self, model: &DesktopModel) -> (bool, u64) {
        let dir = self.model_dir(model.id);
        let mut ok = true;
        let mut size = 0u64;
        for f in model.files {
            match std::fs::metadata(dir.join(f.path)) {
                Ok(m) if m.is_file() && m.len() > 0 => size += m.len(),
                _ => ok = false,
            }
        }
        (ok, size)
    }

    pub fn status(&self) -> SpeechStatus {
        let capture = self.capture.lock().unwrap();
        let downloads = self.downloads.lock().unwrap();
        let models = MODELS
            .iter()
            .map(|m| {
                let (installed, size_bytes) = self.installed(m);
                let download = if installed { None } else { downloads.get(m.id).cloned() };
                ModelStatus { id: m.id.to_string(), installed, size_bytes, download }
            })
            .collect();
        SpeechStatus { supported: true, recording: capture.recording, models }
    }

    // ---- Capture ---------------------------------------------------------------------------

    fn stop_thread(capture: &mut Capture) {
        if let Some(tx) = capture.stop.take() {
            let _ = tx.send(());
        }
        if let Some(handle) = capture.thread.take() {
            let _ = handle.join();
        }
        capture.recording = false;
    }

    pub fn record_start(self: &Arc<Self>) -> Result<(), String> {
        {
            let mut c = self.capture.lock().unwrap();
            Self::stop_thread(&mut c);
            c.pcm.clear();
            c.level = 0.0;
            c.error = None;
            c.generation += 1;
            c.recording = true;
        }
        let (tx, rx) = std::sync::mpsc::channel::<()>();
        let generation = self.capture.lock().unwrap().generation;
        self.capture.lock().unwrap().stop = Some(tx);
        let speech = Arc::clone(self);
        let handle = std::thread::Builder::new()
            .name("clanker-mic".into())
            .spawn(move || {
                if let Err(e) = run_capture(&speech, generation, rx) {
                    let mut c = speech.capture.lock().unwrap();
                    if c.generation == generation {
                        c.error = Some(e);
                        c.recording = false;
                    }
                }
            })
            .map_err(|e| format!("Couldn't start the microphone thread: {e}"))?;
        self.capture.lock().unwrap().thread = Some(handle);
        Ok(())
    }

    fn finish(&self) {
        let mut c = self.capture.lock().unwrap();
        Self::stop_thread(&mut c);
    }

    pub fn record_stop(&self) {
        self.finish();
    }

    pub fn record_cancel(&self) {
        self.finish();
        let mut c = self.capture.lock().unwrap();
        c.pcm.clear();
        c.level = 0.0;
        c.error = None;
    }

    pub fn poll(&self, since: usize) -> PollResult {
        let c = self.capture.lock().unwrap();
        let total = c.pcm.len();
        let from = since.min(total);
        let mut bytes = Vec::with_capacity((total - from) * 2);
        for s in &c.pcm[from..total] {
            bytes.extend_from_slice(&s.to_le_bytes());
        }
        PollResult {
            pcm: base64::engine::general_purpose::STANDARD.encode(bytes),
            total,
            level: c.level,
            recording: c.recording,
            error: c.error.clone(),
        }
    }

    // ---- Models ----------------------------------------------------------------------------

    pub fn install(self: &Arc<Self>, id: &str) -> Result<(), String> {
        let Some(model) = MODELS.iter().find(|m| m.id == id) else {
            return Err(format!("No on-device speech model \"{id}\" for this computer."));
        };
        if self.installed(model).0 {
            return Ok(());
        }
        {
            let mut downloads = self.downloads.lock().unwrap();
            if downloads.get(id).is_some_and(|d| d.status == "downloading") {
                return Ok(());
            }
            downloads.insert(id.to_string(), DownloadInfo { status: "downloading".into(), received: 0, total: model.files.iter().map(|f| f.size).sum(), error: None });
        }
        let speech = Arc::clone(self);
        let id = id.to_string();
        tokio::spawn(async move {
            let result = download_model(&speech, &id).await;
            let mut downloads = speech.downloads.lock().unwrap();
            let entry = downloads.entry(id).or_default();
            match result {
                Ok(()) => {
                    entry.status = "done".into();
                    entry.received = entry.total;
                    entry.error = None;
                }
                Err(e) => {
                    entry.status = "error".into();
                    entry.error = Some(e);
                }
            }
        });
        Ok(())
    }

    pub fn remove(&self, id: &str) -> Result<(), String> {
        let Some(model) = MODELS.iter().find(|m| m.id == id) else {
            return Err(format!("No on-device speech model \"{id}\"."));
        };
        self.engines.lock().unwrap().remove(id);
        self.downloads.lock().unwrap().remove(id);
        let dir = self.model_dir(model.id);
        if dir.exists() {
            std::fs::remove_dir_all(&dir).map_err(|e| format!("Couldn't delete the model: {e}"))?;
        }
        Ok(())
    }

    fn download_progress(&self, id: &str, received: u64) {
        if let Some(d) = self.downloads.lock().unwrap().get_mut(id) {
            d.received = received;
        }
    }

    // ---- Transcription ---------------------------------------------------------------------

    /// Transcribes, then lets the model go once nothing has used it for a while. Called on a thread of
    /// the async runtime, which does the waiting.
    pub fn transcribe(self: &Arc<Self>, wav_b64: &str, model_id: &str, language: Option<&str>, prompt: Option<&str>) -> Result<TranscribeResult, String> {
        let result = self.run_model(wav_b64, model_id, language, prompt);
        let use_no = self.uses.fetch_add(1, Ordering::SeqCst) + 1;
        let speech = Arc::downgrade(self);
        tokio::spawn(async move {
            tokio::time::sleep(KEEP_MODEL).await;
            let Some(speech) = speech.upgrade() else { return };
            let _ = tokio::task::spawn_blocking(move || speech.release(use_no)).await;
        });
        result
    }

    /// Unloads the models, unless one was used since use `use_no`, along with the last recording.
    fn release(&self, use_no: u64) {
        let Ok(mut engines) = self.engines.lock() else { return };
        if self.uses.load(Ordering::SeqCst) != use_no {
            return;
        }
        engines.clear();
        let mut capture = self.capture.lock().unwrap();
        if !capture.recording {
            capture.pcm = Vec::new();
        }
    }

    fn run_model(&self, wav_b64: &str, model_id: &str, language: Option<&str>, _prompt: Option<&str>) -> Result<TranscribeResult, String> {
        let Some(model) = MODELS.iter().find(|m| m.id == model_id) else {
            return Err(format!("No on-device speech model \"{model_id}\" for this computer."));
        };
        if !self.installed(model).0 {
            return Err(format!("The speech model \"{model_id}\" isn't downloaded yet. Download it in Settings → Voice."));
        }
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(wav_b64.as_bytes())
            .map_err(|e| format!("Bad audio data: {e}"))?;
        let samples = parse_wav_pcm16(&bytes)?;
        let audio_ms = (samples.len() as u64 * 1000) / SAMPLE_RATE as u64;
        let started = Instant::now();
        let mut engines = self.engines.lock().map_err(|_| "The speech engine is busy.".to_string())?;
        if !engines.contains_key(model.id) {
            let dir = self.model_dir(model.id);
            let loaded = match model.kind {
                EngineKind::Parakeet => Engine::Parakeet(ParakeetModel::load(&dir, &Quantization::Int8).map_err(|e| format!("Couldn't load the speech model: {e}"))?),
                EngineKind::Nemotron => Engine::Nemotron(NemotronModel::load(&dir).map_err(|e| format!("Couldn't load the speech model: {e}"))?),
            };
            engines.insert(model.id.to_string(), loaded);
        }
        let text = match engines.get_mut(model.id).unwrap() {
            Engine::Parakeet(engine) => engine.transcribe_with(&samples, &ParakeetParams::default()).map_err(|e| format!("Transcription failed: {e}"))?.text,
            Engine::Nemotron(engine) => engine.transcribe(&samples, nemotron::language_id(language)).map_err(|e| format!("Transcription failed: {e}"))?,
        };
        Ok(TranscribeResult { text: text.trim().to_string(), ms: started.elapsed().as_millis() as u64, audio_ms })
    }
}

impl Drop for Speech {
    fn drop(&mut self) {
        let mut c = self.capture.lock().unwrap();
        Speech::stop_thread(&mut c);
    }
}

async fn download_model(speech: &Arc<Speech>, id: &str) -> Result<(), String> {
    let model = MODELS.iter().find(|m| m.id == id).ok_or("Unknown model.")?;
    let dir = speech.model_dir(model.id);
    tokio::fs::create_dir_all(&dir).await.map_err(|e| format!("Couldn't create the model folder: {e}"))?;
    let mut base_received = 0u64;
    for file in model.files {
        let url = format!("https://huggingface.co/{}/resolve/main/{}", model.repo, file.path);
        let dest = dir.join(file.path);
        let part = dir.join(format!("{}.part", file.path));
        let mut attempt = 0;
        loop {
            attempt += 1;
            let res = async {
                let resp = speech.client.get(&url).send().await.map_err(|e| format!("Download failed: {e}"))?;
                if !resp.status().is_success() {
                    return Err(format!("Download failed ({}): {url}", resp.status()));
                }
                let expected = resp.content_length().unwrap_or(file.size);
                let mut stream = resp.bytes_stream();
                let mut out = tokio::fs::File::create(&part).await.map_err(|e| format!("Couldn't write the model: {e}"))?;
                let mut got = 0u64;
                let mut last_report = 0u64;
                use futures_util::StreamExt;
                while let Some(chunk) = stream.next().await {
                    let chunk = chunk.map_err(|e| format!("Download interrupted: {e}"))?;
                    out.write_all(&chunk).await.map_err(|e| format!("Couldn't write the model: {e}"))?;
                    got += chunk.len() as u64;
                    if got - last_report >= 512 * 1024 {
                        last_report = got;
                        speech.download_progress(id, base_received + got);
                    }
                }
                out.flush().await.map_err(|e| format!("Couldn't write the model: {e}"))?;
                drop(out);
                if got == 0 {
                    return Err("The download was empty.".into());
                }
                if expected > 0 && got != expected {
                    return Err(format!("The download stopped early ({got} of {expected} bytes)."));
                }
                tokio::fs::rename(&part, &dest).await.map_err(|e| format!("Couldn't finish saving the model: {e}"))?;
                Ok::<(), String>(())
            }
            .await;
            match res {
                Ok(()) => {
                    base_received += part_size(&dest);
                    speech.download_progress(id, base_received);
                    break;
                }
                Err(e) => {
                    let _ = tokio::fs::remove_file(&part).await;
                    if attempt >= 3 {
                        return Err(e);
                    }
                    tokio::time::sleep(Duration::from_secs(2)).await;
                }
            }
        }
    }
    Ok(())
}

fn part_size(path: &std::path::Path) -> u64 {
    std::fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

trait ToF32 {
    fn to_f32(self) -> f32;
}
impl ToF32 for i16 {
    fn to_f32(self) -> f32 {
        self as f32 / 32768.0
    }
}
impl ToF32 for i32 {
    fn to_f32(self) -> f32 {
        self as f32 / 2147483648.0
    }
}
impl ToF32 for i8 {
    fn to_f32(self) -> f32 {
        self as f32 / 128.0
    }
}
impl ToF32 for u16 {
    fn to_f32(self) -> f32 {
        (self as f32 - 32768.0) / 32768.0
    }
}
impl ToF32 for f32 {
    fn to_f32(self) -> f32 {
        self
    }
}

/// Mixes `data` to mono f32 frames.
fn mono_frames<T: ToF32 + Copy>(data: &[T], channels: usize) -> Vec<f32> {
    let channels = channels.max(1);
    let mut out = Vec::with_capacity(data.len() / channels + 1);
    for frame in data.chunks(channels) {
        let mut sum = 0.0f32;
        for s in frame {
            sum += s.to_f32();
        }
        out.push(sum / frame.len() as f32);
    }
    out
}

/// Streaming linear-interpolation resampler to 16 kHz. `cursor` carries the fractional position
/// between chunks. Returns the new PCM16 samples.
fn resample_push(input: &[f32], in_rate: u32, cursor: &mut f64, out: &mut Vec<i16>) {
    if input.is_empty() {
        return;
    }
    let step = in_rate as f64 / SAMPLE_RATE as f64;
    let n = input.len();
    let mut i = *cursor;
    while (i as usize) < n {
        let idx = i as usize;
        let frac = (i - idx as f64) as f32;
        let a = input[idx];
        let b = if idx + 1 < n { input[idx + 1] } else { a };
        let v = a + (b - a) * frac;
        out.push((v.clamp(-1.0, 1.0) * 32767.0) as i16);
        i += step;
    }
    *cursor = i - n as f64;
}

fn run_capture(speech: &Arc<Speech>, generation: u64, rx: std::sync::mpsc::Receiver<()>) -> Result<(), String> {
    let host = cpal::default_host();
    let device = host.default_input_device().ok_or("No microphone was found.")?;
    let config = device.default_input_config().map_err(|e| format!("Couldn't read the microphone settings: {e}"))?;
    let in_rate = config.sample_rate();
    let channels = config.channels() as usize;
    let format = config.sample_format();
    let err_speech = Arc::clone(speech);
    let err_fn = move |err: cpal::Error| {
        use cpal::ErrorKind;
        // WASAPI streams routinely report an overrun/underrun right after start, and some devices
        // toast "realtime denied" while still delivering audio. The stream keeps running in those
        // cases; only errors that end the stream stop the recording.
        if matches!(
            err.kind(),
            ErrorKind::Xrun | ErrorKind::RealtimeDenied | ErrorKind::DeviceChanged | ErrorKind::DeviceBusy
        ) {
            return;
        }
        let mut c = err_speech.capture.lock().unwrap();
        if c.generation == generation {
            c.error = Some(format!("Microphone error: {err}"));
            c.recording = false;
        }
    };

    macro_rules! build {
        ($t:ty) => {{
            let speech2 = Arc::clone(speech);
            let mut cursor = 0f64;
            device
                .build_input_stream(
                    config.clone().into(),
                    move |data: &[$t], _: &cpal::InputCallbackInfo| {
                        let mono = mono_frames(data, channels);
                        let mut pcm = Vec::with_capacity(mono.len() * SAMPLE_RATE as usize / in_rate as usize + 4);
                        resample_push(&mono, in_rate, &mut cursor, &mut pcm);
                        if pcm.is_empty() {
                            return;
                        }
                        let mut c = speech2.capture.lock().unwrap();
                        if c.generation != generation || !c.recording {
                            return;
                        }
                        let mut sum = 0f64;
                        for s in &pcm {
                            let v = *s as f64 / 32768.0;
                            sum += v * v;
                        }
                        c.level = ((sum / pcm.len() as f64).sqrt() as f32).min(1.0);
                        if c.pcm.len() >= MAX_SAMPLES {
                            c.error.get_or_insert_with(|| "Recording reached the 10 minute limit.".into());
                            c.recording = false;
                            return;
                        }
                        let room = MAX_SAMPLES - c.pcm.len();
                        c.pcm.extend_from_slice(&pcm[..pcm.len().min(room)]);
                    },
                    err_fn,
                    None,
                )
                .map_err(|e| format!("Couldn't open the microphone: {e}"))?
        }};
    }

    let stream = match format {
        cpal::SampleFormat::I16 => build!(i16),
        cpal::SampleFormat::I32 => build!(i32),
        cpal::SampleFormat::F32 => build!(f32),
        cpal::SampleFormat::I8 => build!(i8),
        cpal::SampleFormat::U16 => build!(u16),
        other => return Err(format!("Unsupported microphone sample format: {other}")),
    };
    stream.play().map_err(|e| format!("Couldn't start the microphone: {e}"))?;
    let _ = rx.recv();
    drop(stream);
    Ok(())
}

/// Turns a 16 kHz mono PCM16 WAV into f32 samples in -1..1. Pure; unit tested.
pub fn parse_wav_pcm16(bytes: &[u8]) -> Result<Vec<f32>, String> {
    if bytes.len() < 44 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err("The audio wasn't a WAV file.".into());
    }
    let mut at = 12usize;
    let mut ok_format = false;
    while at + 8 <= bytes.len() {
        let id = &bytes[at..at + 4];
        let size = u32::from_le_bytes([bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]]) as usize;
        let body = at + 8;
        if id == b"fmt " && size >= 16 && body + 16 <= bytes.len() {
            let format = u16::from_le_bytes([bytes[body], bytes[body + 1]]);
            let channels = u16::from_le_bytes([bytes[body + 2], bytes[body + 3]]);
            let rate = u32::from_le_bytes([bytes[body + 4], bytes[body + 5], bytes[body + 6], bytes[body + 7]]);
            let bits = u16::from_le_bytes([bytes[body + 14], bytes[body + 15]]);
            ok_format = format == 1 && channels == 1 && rate == SAMPLE_RATE && bits == 16;
        } else if id == b"data" {
            if !ok_format {
                return Err("The audio must be 16 kHz mono 16-bit PCM.".into());
            }
            let end = (body + size).min(bytes.len());
            let data = &bytes[body..end];
            let mut out = Vec::with_capacity(data.len() / 2);
            for pair in data.chunks_exact(2) {
                out.push(i16::from_le_bytes([pair[0], pair[1]]) as f32 / 32768.0);
            }
            return Ok(out);
        }
        at = body + size + (size & 1);
    }
    Err("The WAV file has no audio data.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wav(samples: &[i16], rate: u32, channels: u16, bits: u16) -> Vec<u8> {
        let data: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        let mut out = Vec::new();
        out.extend_from_slice(b"RIFF");
        out.extend_from_slice(&((36 + data.len()) as u32).to_le_bytes());
        out.extend_from_slice(b"WAVE");
        out.extend_from_slice(b"fmt ");
        out.extend_from_slice(&16u32.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&channels.to_le_bytes());
        out.extend_from_slice(&rate.to_le_bytes());
        out.extend_from_slice(&(rate * 2).to_le_bytes());
        out.extend_from_slice(&2u16.to_le_bytes());
        out.extend_from_slice(&bits.to_le_bytes());
        out.extend_from_slice(b"data");
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(&data);
        out
    }

    #[test]
    fn parses_a_16k_mono_pcm16_wav() {
        let bytes = wav(&[0, 16384, -16384, 32767, -32768], 16000, 1, 16);
        let s = parse_wav_pcm16(&bytes).unwrap();
        assert_eq!(s.len(), 5);
        assert!((s[1] - 0.5).abs() < 0.001);
        assert!((s[2] + 0.5).abs() < 0.001);
        assert!((s[4] + 1.0).abs() < 0.001);
    }

    #[test]
    fn rejects_bad_format_and_non_wav() {
        assert!(parse_wav_pcm16(b"not a wav").is_err());
        let stereo = wav(&[0, 0, 0, 0], 16000, 2, 16);
        assert!(parse_wav_pcm16(&stereo).is_err());
        let rate48 = wav(&[0, 0], 48000, 1, 16);
        assert!(parse_wav_pcm16(&rate48).is_err());
        let eight = wav(&[0, 0], 16000, 1, 8);
        assert!(parse_wav_pcm16(&eight).is_err());
    }

    #[test]
    fn resamples_48k_to_16k_keeping_the_signal() {
        // 48 kHz sine at 1 kHz for 100 ms -> 1600 samples at 16 kHz.
        let input: Vec<f32> = (0..4800).map(|i| (2.0 * std::f32::consts::PI * 1000.0 * i as f32 / 48000.0).sin()).collect();
        let mut cursor = 0.0;
        let mut out = Vec::new();
        for chunk in input.chunks(480) {
            resample_push(chunk, 48000, &mut cursor, &mut out);
        }
        assert!((out.len() as i32 - 1600).abs() <= 2, "len {}", out.len());
        // Zero crossings of a 1 kHz tone over 100 ms: about 200.
        let crossings = out.windows(2).filter(|w| (w[0] >= 0) != (w[1] >= 0)).count();
        assert!((crossings as i32 - 200).abs() <= 4, "crossings {crossings}");
    }

    #[test]
    fn resamples_44k_and_32k_without_drifting() {
        for rate in [44100u32, 32000, 8000] {
            let input = vec![0.25f32; rate as usize]; // 1 second of DC
            let mut cursor = 0.0;
            let mut out = Vec::new();
            for chunk in input.chunks(1024) {
                resample_push(chunk, rate, &mut cursor, &mut out);
            }
            assert!((out.len() as i32 - 16000).abs() <= 2, "rate {rate} len {}", out.len());
            assert!(out.iter().all(|s| (*s as i32 - 8192).abs() <= 2));
        }
    }

    #[test]
    fn mono_mixes_channels() {
        let stereo = [1.0f32, 0.0, 0.5, 0.5, -1.0, 1.0];
        let m = mono_frames(&stereo, 2);
        assert_eq!(m, vec![0.5, 0.5, 0.0]);
    }
}
