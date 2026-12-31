//! What `expo.modules.clankerwhatsapp.Native` (modules/clanker-whatsapp) calls.
#![cfg(target_os = "android")]

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;
use std::sync::{Arc, OnceLock};

use clanker_whatsapp::WhatsApp;
use jni::objects::{JClass, JString};
use jni::JNIEnv;
use serde_json::json;
use tokio::runtime::Runtime;

static WHATSAPP: OnceLock<Arc<WhatsApp>> = OnceLock::new();

fn runtime() -> &'static Runtime {
    static RUNTIME: OnceLock<Runtime> = OnceLock::new();
    RUNTIME.get_or_init(|| tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().expect("a runtime"))
}

/// Runs `f`, throwing what goes wrong in it as a Java exception.
fn guard<'l, T: Default>(env: &mut JNIEnv<'l>, f: impl FnOnce(&mut JNIEnv<'l>) -> anyhow::Result<T>) -> T {
    let message = match catch_unwind(AssertUnwindSafe(|| f(env))) {
        Ok(Ok(value)) => return value,
        Ok(Err(e)) => format!("{e:#}"),
        Err(_) => "Something went wrong in clanker-whatsapp.".into(),
    };
    if !env.exception_check().unwrap_or(true) {
        let _ = env.throw_new("java/lang/IllegalStateException", message);
    }
    T::default()
}

/// Opens what's kept in `dir`, and connects when it was linked. Only the first call does anything.
#[no_mangle]
pub extern "system" fn Java_expo_modules_clankerwhatsapp_Native_open<'l>(mut env: JNIEnv<'l>, _: JClass<'l>, dir: JString<'l>, cache: JString<'l>) {
    guard(&mut env, |env| {
        let dir = String::from(env.get_string(&dir)?);
        let cache = String::from(env.get_string(&cache)?);
        WHATSAPP.get_or_init(|| {
            // Android has no shared folder for temporary files, which SQLite needs for large sorts.
            std::env::set_var("SQLITE_TMPDIR", cache);
            let whatsapp = WhatsApp::new(Path::new(&dir));
            let _in = runtime().enter();
            whatsapp.resume();
            whatsapp
        });
        Ok(())
    })
}

/// `{ "value": ... }` or `{ "error": "..." }`. Blocks until it's done.
#[no_mangle]
pub extern "system" fn Java_expo_modules_clankerwhatsapp_Native_call<'l>(mut env: JNIEnv<'l>, _: JClass<'l>, what: JString<'l>, body: JString<'l>) -> JString<'l> {
    guard(&mut env, |env| {
        let what = String::from(env.get_string(&what)?);
        let body = String::from(env.get_string(&body)?);
        let whatsapp = WHATSAPP.get().ok_or_else(|| anyhow::anyhow!("WhatsApp isn’t open."))?;
        let answer = match runtime().block_on(whatsapp.call(&what, body.as_bytes())) {
            Ok(value) => json!({ "value": value }),
            Err(e) => json!({ "error": e.message }),
        };
        Ok(env.new_string(answer.to_string())?)
    })
}

/// The app came back on screen, or the network changed.
#[no_mangle]
pub extern "system" fn Java_expo_modules_clankerwhatsapp_Native_wake<'l>(mut env: JNIEnv<'l>, _: JClass<'l>) {
    guard(&mut env, |_| {
        if let Some(whatsapp) = WHATSAPP.get().cloned() {
            runtime().spawn(async move { whatsapp.wake().await });
        }
        Ok(())
    })
}
