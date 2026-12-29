//! Pictures in WhatsApp messages: photos, stickers, and the stills of videos and link previews.
//!
//! A message only says where its picture is and the key that opens it. That is kept with the message,
//! and the picture is fetched when it's asked for, so chats nobody looks at cost nothing.

use std::io::Cursor;
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine};
use image::{DynamicImage, ImageDecoder, ImageReader};
use serde::Serialize;
use whatsapp_rust::download::{DownloadLimits, DownloadParams, Downloadable, MediaType};
use whatsapp_rust::prelude::*;
use whatsapp_rust::protobuf::MessageField;
use whatsapp_rust::wacore::proto_helpers::MessageExt;
use whatsapp_rust::waproto::whatsapp as wa;

const TIMEOUT: Duration = Duration::from_secs(30);
const MAX_BYTES: u64 = 20 * 1024 * 1024;
/// As large as models look at (MAX_EDGE in src/lib/attachments.ts).
const MAX_EDGE: u32 = 1568;
/// Per side. A small file can unpack to a picture that fills the memory.
const MAX_SIDE: u32 = 16_000;

/// What a message has to look at, and what it takes to get it.
#[derive(Clone, Debug, PartialEq)]
pub struct Picture {
    pub kind: &'static str,
    pub data: Vec<u8>,
}

#[derive(Serialize)]
pub struct Jpeg {
    pub jpeg: String,
    pub width: u32,
    pub height: u32,
}

/// The client's messages can't be written out as structs, so they're filled in.
pub(crate) fn with<T: Default>(fill: impl FnOnce(&mut T)) -> T {
    let mut t = T::default();
    fill(&mut t);
    t
}

/// The picture in a message, if there is one. Never that of a view-once message: its sender meant it to be seen once.
pub fn picture(m: &wa::Message) -> Option<Picture> {
    if m.is_view_once() {
        return None;
    }
    let base = m.get_base_message();
    let mut keep = wa::Message::default();
    // What a message answers comes with it, and isn't part of the picture.
    let kind = if let Some(i) = base.image_message.as_option() {
        let mut i = i.clone();
        i.context_info = Default::default();
        keep.image_message = MessageField::some(i);
        "photo"
    } else if let Some(s) = base.sticker_message.as_option() {
        let mut s = s.clone();
        s.context_info = Default::default();
        keep.sticker_message = MessageField::some(s);
        "sticker"
    } else if let Some(v) = base.video_message.as_option().filter(|v| v.jpeg_thumbnail.is_some()) {
        keep.video_message = MessageField::some(with(|x: &mut wa::message::VideoMessage| x.jpeg_thumbnail = v.jpeg_thumbnail.clone()));
        "video"
    } else if let Some(d) = base.document_message.as_option().filter(|d| d.mimetype.as_deref().is_some_and(|t| t.starts_with("image/"))) {
        let mut d = d.clone();
        d.context_info = Default::default();
        keep.document_message = MessageField::some(d);
        "photo"
    } else if let Some(t) = base.extended_text_message.as_option().filter(|t| t.jpeg_thumbnail.is_some() || t.thumbnail_direct_path.is_some()) {
        keep.extended_text_message = MessageField::some(with(|x: &mut wa::message::ExtendedTextMessage| {
            x.jpeg_thumbnail = t.jpeg_thumbnail.clone();
            x.thumbnail_direct_path = t.thumbnail_direct_path.clone();
            x.thumbnail_sha256 = t.thumbnail_sha256.clone();
            x.thumbnail_enc_sha256 = t.thumbnail_enc_sha256.clone();
            x.media_key = t.media_key.clone();
        }));
        "link"
    } else {
        return None;
    };
    Some(Picture { kind, data: keep.encode_to_vec() })
}

/// Fetches a kept picture. The flag says it's only the small preview that came with the message,
/// for when WhatsApp no longer has the full one or there's no connection.
pub async fn fetch(client: Option<&Client>, data: &[u8]) -> Result<(Jpeg, bool), String> {
    let m = wa::Message::decode_from_slice(data).map_err(|e| e.to_string())?;
    let (full, small): (Option<Box<dyn Downloadable>>, Option<Vec<u8>>) = if let Some(i) = m.image_message.as_option() {
        (Some(Box::new(i.clone())), i.jpeg_thumbnail.as_ref().map(|t| t.to_vec()))
    } else if let Some(s) = m.sticker_message.as_option() {
        // A Lottie sticker is a drawing in code, not a picture.
        let full = (!s.is_lottie.unwrap_or(false)).then(|| Box::new(s.clone()) as Box<dyn Downloadable>);
        (full, s.png_thumbnail.as_ref().map(|t| t.to_vec()))
    } else if let Some(d) = m.document_message.as_option() {
        (Some(Box::new(d.clone())), d.jpeg_thumbnail.as_ref().map(|t| t.to_vec()))
    } else if let Some(v) = m.video_message.as_option() {
        (None, v.jpeg_thumbnail.as_ref().map(|t| t.to_vec()))
    } else if let Some(t) = m.extended_text_message.as_option() {
        (preview(t).map(|p| Box::new(p) as Box<dyn Downloadable>), t.jpeg_thumbnail.as_ref().map(|t| t.to_vec()))
    } else {
        (None, None)
    };

    let mut why = "WhatsApp isn’t connected right now".to_string();
    if let (Some(client), Some(full)) = (client, full.as_ref()) {
        let got = tokio::time::timeout(TIMEOUT, client.download(full.as_ref(), DownloadLimits::new(MAX_BYTES, MAX_BYTES))).await;
        match got {
            Ok(Ok(bytes)) => match jpeg(bytes).await {
                Ok(picture) => return Ok((picture, false)),
                Err(e) => why = e,
            },
            Ok(Err(e)) => why = e.to_string(),
            Err(_) => why = "it took too long to download".into(),
        }
    }
    match small {
        Some(bytes) => jpeg(bytes).await.map(|p| (p, true)),
        None => Err(why),
    }
}

/// The larger picture of a link preview, where the sender's app uploaded one.
fn preview(t: &wa::message::ExtendedTextMessage) -> Option<DownloadParams> {
    DownloadParams::encrypted(
        t.thumbnail_direct_path.clone()?,
        t.media_key.as_deref()?,
        t.thumbnail_sha256.as_deref()?,
        t.thumbnail_enc_sha256.as_deref()?,
        0,
        MediaType::LinkThumbnail,
    )
    .ok()
}

/// Any picture as a JPEG no larger than models look at.
pub async fn jpeg(bytes: Vec<u8>) -> Result<Jpeg, String> {
    tokio::task::spawn_blocking(move || convert(&bytes).map_err(|e| format!("the picture can’t be read ({e})")))
        .await
        .map_err(|e| e.to_string())?
}

pub(crate) fn convert(bytes: &[u8]) -> image::ImageResult<Jpeg> {
    let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_SIDE);
    limits.max_image_height = Some(MAX_SIDE);
    reader.limits(limits);
    let mut decoder = reader.into_decoder()?;
    let turned = decoder.orientation()?;
    let mut img = DynamicImage::from_decoder(decoder)?;
    img.apply_orientation(turned);
    if img.width().max(img.height()) > MAX_EDGE {
        img = img.resize(MAX_EDGE, MAX_EDGE, image::imageops::FilterType::Triangle);
    }
    // JPEG has no transparency, and what's behind a sticker would otherwise come out black.
    let mut flat = image::RgbImage::new(img.width(), img.height());
    for (to, from) in flat.pixels_mut().zip(img.to_rgba8().pixels()) {
        let [r, g, b, a] = from.0;
        let over = |c: u8| ((u32::from(c) * u32::from(a) + 255 * (255 - u32::from(a))) / 255) as u8;
        to.0 = [over(r), over(g), over(b)];
    }
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 82).encode_image(&flat)?;
    Ok(Jpeg { jpeg: STANDARD.encode(out), width: flat.width(), height: flat.height() })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(w: u32, h: u32, px: [u8; 4]) -> Vec<u8> {
        let mut out = Vec::new();
        image::RgbaImage::from_pixel(w, h, image::Rgba(px)).write_to(&mut Cursor::new(&mut out), image::ImageFormat::Png).unwrap();
        out
    }

    fn photo(fill: impl FnOnce(&mut wa::message::ImageMessage)) -> wa::Message {
        with(|m: &mut wa::Message| m.image_message = MessageField::some(with(fill)))
    }

    #[test]
    fn a_photo_is_kept_without_what_it_answers() {
        let m = photo(|i| {
            i.direct_path = Some("/v/x".into());
            i.context_info = MessageField::some(with(|c: &mut wa::ContextInfo| c.participant = Some("someone".into())));
        });
        let p = picture(&m).unwrap();
        assert_eq!(p.kind, "photo");
        let back = wa::Message::decode_from_slice(&p.data).unwrap();
        let i = back.image_message.as_option().unwrap();
        assert_eq!(i.direct_path.as_deref(), Some("/v/x"));
        assert!(!i.context_info.is_set());
    }

    #[test]
    fn view_once_and_plain_text_have_no_picture() {
        assert_eq!(picture(&photo(|i| i.view_once = Some(true))), None);
        assert_eq!(picture(&with(|m: &mut wa::Message| m.conversation = Some("hi".into()))), None);
    }

    #[test]
    fn a_link_preview_and_a_video_give_their_still() {
        let link = with(|m: &mut wa::Message| m.extended_text_message = MessageField::some(with(|t: &mut wa::message::ExtendedTextMessage| t.jpeg_thumbnail = Some(vec![1].into()))));
        assert_eq!(picture(&link).unwrap().kind, "link");
        let video = with(|m: &mut wa::Message| m.video_message = MessageField::some(with(|v: &mut wa::message::VideoMessage| v.jpeg_thumbnail = Some(vec![1].into()))));
        assert_eq!(picture(&video).unwrap().kind, "video");
    }

    #[tokio::test]
    async fn without_a_connection_the_small_one_does() {
        let m = photo(|i| i.jpeg_thumbnail = Some(png(8, 4, [9, 9, 9, 255]).into()));
        let (p, small) = fetch(None, &picture(&m).unwrap().data).await.unwrap();
        assert_eq!((p.width, p.height, small), (8, 4, true));
        assert!(fetch(None, &picture(&photo(|_| {})).unwrap().data).await.is_err());
    }

    #[test]
    fn large_pictures_shrink_and_clear_ones_get_a_white_back() {
        let j = convert(&png(3136, 100, [0, 0, 0, 0])).unwrap();
        assert_eq!((j.width, j.height), (1568, 50));
        let back = image::load_from_memory(&STANDARD.decode(j.jpeg).unwrap()).unwrap().to_rgb8();
        assert!(back.get_pixel(5, 5).0.iter().all(|c| *c > 250));
        assert!(convert(b"not a picture").is_err());
    }
}
