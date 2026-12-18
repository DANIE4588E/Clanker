//! Nemotron Labs Unified ASR 0.6B (NVIDIA) on ONNX Runtime: a FastConformer encoder conditioned on
//! a language prompt, and an RNN-T prediction network + joint decoded greedily. transcribe-rs has no
//! engine for it (its Parakeet engine can't pass the encoder's `language` input), so this drives the
//! three ONNX graphs directly, with transcribe-rs's session setup (same execution providers).
//!
//! The files come from the `onashia/nemotron-labs-unified-asr-0.6b-webgpu` conversion:
//! - `preprocessor.onnx`: `waveforms` f32 [B, N], `waveforms_lens` i64 [B] -> `features` [B, 128, T], `features_lens`
//! - `encoder-model.q4.onnx`: `audio_signal`, `length`, `language` i64 [B] -> `outputs` [B, 1024, T/8], `encoded_lengths`
//! - `decoder_joint-model.int8.onnx`: `encoder_outputs` [B, 1024, 1], `targets` i32 [B, 1], `target_length` i32 [B],
//!   `input_states_1`/`input_states_2` [2, B, 640] -> `outputs` logits [B, 1, 1, V] and the next states
//! - `vocab.txt`: "piece id" per line, blank last

use std::path::Path;

use ort::inputs;
use ort::session::Session;
use ort::value::Tensor;
use transcribe_rs::onnx::session::create_session;

/// Greedy RNN-T: at most this many tokens per encoder frame before moving on.
const MAX_SYMBOLS_PER_FRAME: usize = 10;
/// The model's prompt id for "detect the language".
const AUTO_LANGUAGE: i64 = 127;
/// Silence put before the audio, as transcribe-rs does for Parakeet: the first word is clipped less.
const LEADING_SILENCE_SAMPLES: usize = 16_000 / 4;

/// The encoder's language prompt id for an ISO-639-1 code; anything it doesn't know detects.
pub fn language_id(code: Option<&str>) -> i64 {
    match code.unwrap_or("auto") {
        "en" => 0,
        "es" => 3,
        "fr" => 8,
        "de" => 9,
        "ru" => 11,
        "pt" => 13,
        "it" => 15,
        "nl" => 16,
        "pl" => 17,
        "uk" => 19,
        "ro" => 20,
        "el" => 21,
        "cs" => 22,
        "hu" => 23,
        "sv" => 24,
        "da" => 25,
        "fi" => 26,
        "sk" => 28,
        "hr" => 29,
        "bg" => 30,
        "lt" => 31,
        "et" => 60,
        "lv" => 61,
        "sl" => 62,
        "mt" => 102,
        _ => AUTO_LANGUAGE,
    }
}

pub struct NemotronModel {
    preprocessor: Session,
    encoder: Session,
    decoder_joint: Session,
    vocab: Vec<String>,
    blank: usize,
    /// Decoder state shape: (layers, hidden).
    state: (usize, usize),
}

fn err(what: &str) -> impl Fn(ort::Error) -> String + '_ {
    move |e| format!("{what}: {e}")
}

impl NemotronModel {
    pub fn load(dir: &Path) -> Result<Self, String> {
        let open = |name: &str| create_session(&dir.join(name)).map_err(|e| format!("Couldn't open {name}: {e}"));
        let preprocessor = open("preprocessor.onnx")?;
        let encoder = open("encoder-model.q4.onnx")?;
        let decoder_joint = open("decoder_joint-model.int8.onnx")?;
        let (vocab, blank) = load_vocab(&dir.join("vocab.txt"))?;
        let state = decoder_joint
            .inputs()
            .iter()
            .find(|i| i.name() == "input_states_1")
            .and_then(|i| i.dtype().tensor_shape())
            .filter(|s| s.len() == 3 && s[0] > 0 && s[2] > 0)
            .map(|s| (s[0] as usize, s[2] as usize))
            .unwrap_or((2, 640));
        Ok(NemotronModel { preprocessor, encoder, decoder_joint, vocab, blank, state })
    }

    /// Transcribes 16 kHz mono samples in -1..1. `language` is a prompt id from [`language_id`].
    pub fn transcribe(&mut self, samples: &[f32], language: i64) -> Result<String, String> {
        let mut wave = vec![0f32; LEADING_SILENCE_SAMPLES];
        wave.extend_from_slice(samples);
        let n = wave.len();

        // Log-mel features.
        let (features, feature_shape, feature_len) = {
            let out = self
                .preprocessor
                .run(inputs![
                    "waveforms" => Tensor::from_array(([1usize, n], wave)).map_err(err("Bad audio"))?,
                    "waveforms_lens" => Tensor::from_array(([1usize], vec![n as i64])).map_err(err("Bad audio"))?,
                ])
                .map_err(err("Feature extraction failed"))?;
            let (shape, data) = out
                .get("features")
                .ok_or("Feature extraction gave no features.")?
                .try_extract_tensor::<f32>()
                .map_err(err("Feature extraction failed"))?;
            let shape: Vec<usize> = shape.iter().map(|&d| d as usize).collect();
            let (_, lens) = out
                .get("features_lens")
                .ok_or("Feature extraction gave no lengths.")?
                .try_extract_tensor::<i64>()
                .map_err(err("Feature extraction failed"))?;
            (data.to_vec(), shape, lens.first().copied().unwrap_or(0))
        };
        if feature_shape.len() != 3 {
            return Err("Feature extraction gave an unexpected shape.".into());
        }

        // Encoder, with the language prompt.
        let (frames, dim) = {
            let out = self
                .encoder
                .run(inputs![
                    "audio_signal" => Tensor::from_array(([feature_shape[0], feature_shape[1], feature_shape[2]], features)).map_err(err("Bad features"))?,
                    "length" => Tensor::from_array(([1usize], vec![feature_len])).map_err(err("Bad features"))?,
                    "language" => Tensor::from_array(([1usize], vec![language])).map_err(err("Bad language"))?,
                ])
                .map_err(err("The encoder failed"))?;
            let (shape, data) = out
                .get("outputs")
                .ok_or("The encoder gave no output.")?
                .try_extract_tensor::<f32>()
                .map_err(err("The encoder failed"))?;
            if shape.len() != 3 {
                return Err("The encoder gave an unexpected shape.".into());
            }
            let (dim, t) = (shape[1] as usize, shape[2] as usize);
            let (_, lens) = out
                .get("encoded_lengths")
                .ok_or("The encoder gave no lengths.")?
                .try_extract_tensor::<i64>()
                .map_err(err("The encoder failed"))?;
            let len = (lens.first().copied().unwrap_or(t as i64).max(0) as usize).min(t);
            // [1, dim, T] -> one contiguous [dim] vector per frame.
            let frames: Vec<Vec<f32>> = (0..len).map(|f| (0..dim).map(|d| data[d * t + f]).collect()).collect();
            (frames, dim)
        };

        // Greedy RNN-T decoding.
        let (layers, hidden) = self.state;
        let mut state1 = vec![0f32; layers * hidden];
        let mut state2 = vec![0f32; layers * hidden];
        let mut last = self.blank as i32;
        let mut tokens: Vec<usize> = Vec::new();
        let mut t = 0;
        let mut emitted = 0;
        while t < frames.len() {
            let out = self
                .decoder_joint
                .run(inputs![
                    "encoder_outputs" => Tensor::from_array(([1usize, dim, 1], frames[t].clone())).map_err(err("Bad frame"))?,
                    "targets" => Tensor::from_array(([1usize, 1], vec![last])).map_err(err("Bad token"))?,
                    "target_length" => Tensor::from_array(([1usize], vec![1i32])).map_err(err("Bad token"))?,
                    "input_states_1" => Tensor::from_array(([layers, 1, hidden], state1.clone())).map_err(err("Bad state"))?,
                    "input_states_2" => Tensor::from_array(([layers, 1, hidden], state2.clone())).map_err(err("Bad state"))?,
                ])
                .map_err(err("The decoder failed"))?;
            let (_, logits) = out
                .get("outputs")
                .ok_or("The decoder gave no logits.")?
                .try_extract_tensor::<f32>()
                .map_err(err("The decoder failed"))?;
            let logits = &logits[..logits.len().min(self.vocab.len())];
            let token = logits
                .iter()
                .enumerate()
                .max_by(|a, b| a.1.partial_cmp(b.1).unwrap_or(std::cmp::Ordering::Equal))
                .map(|(i, _)| i)
                .unwrap_or(self.blank);
            if token != self.blank {
                for (name, dest) in [("output_states_1", &mut state1), ("output_states_2", &mut state2)] {
                    let (_, s) = out
                        .get(name)
                        .ok_or("The decoder gave no state.")?
                        .try_extract_tensor::<f32>()
                        .map_err(err("The decoder failed"))?;
                    dest.clear();
                    dest.extend_from_slice(s);
                }
                tokens.push(token);
                last = token as i32;
                emitted += 1;
            }
            if token == self.blank || emitted == MAX_SYMBOLS_PER_FRAME {
                t += 1;
                emitted = 0;
            }
        }
        Ok(detokenize(&self.vocab, &tokens))
    }
}

/// Reads "piece id" lines into a table indexed by id, and finds the blank (`<blk>`, else the last id).
fn load_vocab(path: &Path) -> Result<(Vec<String>, usize), String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("Couldn't read the vocabulary: {e}"))?;
    parse_vocab(&text)
}

fn parse_vocab(text: &str) -> Result<(Vec<String>, usize), String> {
    let mut entries: Vec<(usize, &str)> = Vec::new();
    for line in text.lines() {
        let line = line.trim_end_matches('\r');
        let Some((piece, id)) = line.rsplit_once(' ') else { continue };
        let Ok(id) = id.parse::<usize>() else { continue };
        entries.push((id, piece));
    }
    let size = entries.iter().map(|(id, _)| id + 1).max().ok_or("The vocabulary is empty.")?;
    let mut vocab = vec![String::new(); size];
    for (id, piece) in entries {
        vocab[id] = piece.to_string();
    }
    let blank = vocab.iter().position(|p| p == "<blk>").unwrap_or(size - 1);
    Ok((vocab, blank))
}

/// SentencePiece pieces to text: `▁` starts a word; control pieces like `<unk>` are dropped.
fn detokenize(vocab: &[String], tokens: &[usize]) -> String {
    let mut out = String::new();
    for &t in tokens {
        let Some(piece) = vocab.get(t) else { continue };
        if piece.starts_with('<') && piece.ends_with('>') {
            continue;
        }
        out.push_str(&piece.replace('\u{2581}', " "));
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_vocab_and_finds_blank() {
        let (vocab, blank) = parse_vocab("<unk> 0\n\u{2581}he 1\nllo 2\n\u{2581}world 3\n<blk> 4\n").unwrap();
        assert_eq!(vocab.len(), 5);
        assert_eq!(blank, 4);
        assert_eq!(detokenize(&vocab, &[1, 2, 3]), "hello world");
        assert_eq!(detokenize(&vocab, &[0, 1, 2]), "hello");
    }

    /// Runs the real model: `CLANKER_NEMOTRON_DIR=<model folder> CLANKER_NEMOTRON_WAV=<16 kHz mono
    /// PCM16 wav> cargo test --lib nemotron -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn transcribes_a_wav_with_the_real_model() {
        let dir = std::env::var("CLANKER_NEMOTRON_DIR").expect("CLANKER_NEMOTRON_DIR");
        let wav = std::fs::read(std::env::var("CLANKER_NEMOTRON_WAV").expect("CLANKER_NEMOTRON_WAV")).unwrap();
        let samples = crate::speech::parse_wav_pcm16(&wav).unwrap();
        let mut model = NemotronModel::load(Path::new(&dir)).unwrap();
        for lang in [Some("en"), None] {
            let started = std::time::Instant::now();
            let text = model.transcribe(&samples, language_id(lang)).unwrap();
            println!("{lang:?} ({} ms): {text}", started.elapsed().as_millis());
            assert!(text.to_lowercase().contains("fox"), "{text}");
        }
    }

    #[test]
    fn maps_languages_and_falls_back_to_detect() {
        assert_eq!(language_id(Some("en")), 0);
        assert_eq!(language_id(Some("de")), 9);
        assert_eq!(language_id(Some("auto")), AUTO_LANGUAGE);
        assert_eq!(language_id(Some("zh")), AUTO_LANGUAGE);
        assert_eq!(language_id(None), AUTO_LANGUAGE);
    }
}
