//! Outgoing WhatsApp attachments. The caller supplies bytes, never a host path or URL.
use crate::whatsapp_media::with;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use std::time::Duration;
use whatsapp_rust::{
    download::MediaType, prelude::Client, wacore::sticker_pack::MediaUploadInfo,
    waproto::whatsapp as wa, UploadOptions,
};

const MAX: usize = 50 * 1024 * 1024;

#[derive(Deserialize)]
pub struct Attachment {
    name: String,
    data: String,
    #[serde(default)]
    document: bool,
}

struct File {
    name: String,
    mime: String,
    kind: MediaType,
    dimensions: Option<(u32, u32)>,
    thumbnail: Option<Vec<u8>>,
}

impl Attachment {
    fn prepare(self) -> Result<(File, Vec<u8>), String> {
        let name = self.name;
        if name.trim().is_empty()
            || name.contains(['/', '\\'])
            || name.chars().any(char::is_control)
        {
            return Err("Invalid attachment name.".into());
        }
        if self.data.len() > MAX.div_ceil(3) * 4 {
            return Err("Attachment exceeds 50 MiB.".into());
        }
        let mut bytes = STANDARD
            .decode(self.data)
            .map_err(|_| "Invalid attachment data.")?;
        if bytes.is_empty() || bytes.len() > MAX {
            return Err("Send a nonempty file up to 50 MiB.".into());
        }
        let mime = mime_guess::from_path(&name)
            .first_or_octet_stream()
            .to_string();
        let mut file = File {
            name,
            mime,
            kind: MediaType::Document,
            dimensions: None,
            thumbnail: None,
        };
        if !self.document {
            match file.mime.as_str() {
                "image/jpeg" | "image/png" | "image/webp" | "image/bmp" => {
                    let img = crate::whatsapp_media::convert(&bytes)
                        .map_err(|_| "Cannot read this image. Send as a document instead.")?;
                    bytes = STANDARD.decode(img.jpeg).map_err(|_| "Invalid photo.")?;
                    file.dimensions = Some((img.width, img.height));
                    file.mime = "image/jpeg".into();
                    file.kind = MediaType::Image;
                    let thumb = image::load_from_memory(&bytes)
                        .map_err(|_| "Invalid photo.")?
                        .thumbnail(160, 160);
                    let mut jpeg = Vec::new();
                    image::codecs::jpeg::JpegEncoder::new(&mut jpeg)
                        .encode_image(&thumb)
                        .map_err(|_| "Cannot make photo preview.")?;
                    file.thumbnail = Some(jpeg);
                }
                "video/mp4" => {
                    if bytes.get(4..8) != Some(b"ftyp") {
                        return Err("Not an MP4. Send as a document instead.".into());
                    }
                    file.kind = MediaType::Video;
                }
                _ => {}
            }
        }
        Ok((file, bytes))
    }

    pub async fn upload(
        self,
        client: &Client,
        caption: &str,
        mentions: &[String],
    ) -> Result<wa::Message, String> {
        let (file, bytes) = tokio::task::spawn_blocking(move || self.prepare())
            .await
            .map_err(|_| "Attachment processing failed.")??;
        let mut up = tokio::time::timeout(
            Duration::from_secs(180),
            client.upload(bytes, file.kind, UploadOptions::new()),
        )
        .await
        .map_err(|_| "Upload timed out. Nothing sent.")?
        .map_err(|_| "WhatsApp upload failed. Nothing sent.")?;
        let url = std::mem::take(&mut up.url);
        let sidecar = up.streaming_sidecar.take();
        Ok(file.message(up.into(), url, sidecar, caption, mentions))
    }
}

impl File {
    fn message(
        self,
        up: MediaUploadInfo,
        url: String,
        sidecar: Option<Vec<u8>>,
        caption: &str,
        mentions: &[String],
    ) -> wa::Message {
        // The three protobuf types use identical upload fields but have no shared setters.
        macro_rules! populate {
            ($m:ident) => {{
                $m.url = Some(url);
                $m.direct_path = Some(up.direct_path);
                $m.media_key = Some(up.media_key.to_vec());
                $m.media_key_timestamp = Some(up.media_key_timestamp);
                $m.file_sha256 = Some(up.file_sha256.to_vec());
                $m.file_enc_sha256 = Some(up.file_enc_sha256.to_vec());
                $m.file_length = Some(up.file_length);
                $m.mimetype = Some(self.mime);
                $m.caption = Some(caption.into());
                if !mentions.is_empty() {
                    $m.context_info =
                        with(|c: &mut wa::ContextInfo| c.mentioned_jid = mentions.to_vec()).into();
                }
            }};
        }
        let mut msg = wa::Message::default();
        match self.kind {
            MediaType::Image => {
                let m = msg.image_message.get_or_insert_default();
                populate!(m);
                m.jpeg_thumbnail = self.thumbnail;
                if let Some((w, h)) = self.dimensions {
                    m.width = Some(w);
                    m.height = Some(h);
                }
            }
            MediaType::Video => {
                let m = msg.video_message.get_or_insert_default();
                populate!(m);
                m.streaming_sidecar = sidecar;
            }
            _ => {
                let m = msg.document_message.get_or_insert_default();
                populate!(m);
                m.title = Some(self.name.clone());
                m.file_name = Some(self.name);
            }
        }
        msg
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use whatsapp_rust::wacore::proto_helpers::MessageExt;

    fn attachment(name: &str, bytes: &[u8], document: bool) -> Attachment {
        Attachment {
            name: name.into(),
            data: STANDARD.encode(bytes),
            document,
        }
    }

    fn wire(file: File) -> wa::Message {
        let info = MediaUploadInfo::new("/path".into(), [1; 32], [2; 32], [3; 32], 123, 42);
        let m = file.message(
            info,
            "https://example.org/file".into(),
            Some(vec![4]),
            "Clanker: hi",
            &["123@lid".into()],
        );
        assert_eq!(m.get_caption(), Some("Clanker: hi"));
        m
    }

    #[test]
    fn photo_has_dimensions_and_preview() {
        let mut png = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(3, 2)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        let (file, bytes) = attachment("a.png", png.get_ref(), false).prepare().unwrap();
        assert_eq!(
            image::guess_format(&bytes).unwrap(),
            image::ImageFormat::Jpeg
        );
        let msg = wire(file);
        let i = msg.image_message.as_option().unwrap();
        assert_eq!((i.width, i.height), (Some(3), Some(2)));
        assert!(i.jpeg_thumbnail.is_some());
        assert_eq!(
            i.context_info.as_option().unwrap().mentioned_jid,
            ["123@lid"]
        );
    }

    #[test]
    fn mp4_keeps_video_bytes_and_streaming_metadata() {
        let original = b"\0\0\0\x18ftypisom";
        let (file, bytes) = attachment("clip.MP4", original, false).prepare().unwrap();
        assert_eq!(bytes, original);
        let msg = wire(file);
        let v = msg.video_message.as_option().unwrap();
        assert_eq!(v.streaming_sidecar, Some(vec![4]));
        assert_eq!(v.mimetype.as_deref(), Some("video/mp4"));
    }

    #[test]
    fn documents_keep_name_and_bytes() {
        for (name, force) in [
            ("original.png", true),
            ("notes.pdf", false),
            ("source.py", false),
        ] {
            let (file, bytes) = attachment(name, b"original", force).prepare().unwrap();
            assert_eq!(bytes, b"original");
            let msg = wire(file);
            let d = msg.document_message.as_option().unwrap();
            assert_eq!(d.file_name.as_deref(), Some(name));
            assert_eq!(d.file_enc_sha256, Some(vec![3; 32]));
            assert_eq!(d.direct_path.as_deref(), Some("/path"));
        }
    }

    #[test]
    fn rejects_bad_media_and_paths_before_upload() {
        for name in ["broken.jpg", "broken.mp4", "../secret", ""] {
            assert!(attachment(name, b"bad", false).prepare().is_err());
        }
        assert!(attachment("empty.txt", b"", false).prepare().is_err());
    }
}
