//! What `expo.modules.clankerhost.P2p` (modules/clanker-host) calls.
#![cfg(target_os = "android")]

use std::collections::HashMap;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Arc, Mutex, Once, OnceLock};

use clanker_p2p::Node;
use jni::objects::{JByteArray, JClass, JObject, JObjectArray, JString};
use jni::sys::{jint, jobjectArray};
use jni::JNIEnv;
use tokio::runtime::Runtime;

static NODE: Mutex<Option<Arc<Node>>> = Mutex::new(None);

fn runtime() -> &'static Runtime {
    static RUNTIME: OnceLock<Runtime> = OnceLock::new();
    RUNTIME.get_or_init(|| tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().expect("a runtime"))
}

fn node() -> Option<Arc<Node>> {
    NODE.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Runs `f`, throwing what goes wrong in it as a Java exception.
fn guard<'l, T: Default>(env: &mut JNIEnv<'l>, f: impl FnOnce(&mut JNIEnv<'l>) -> anyhow::Result<T>) -> T {
    let message = match catch_unwind(AssertUnwindSafe(|| f(env))) {
        Ok(Ok(value)) => return value,
        Ok(Err(e)) => format!("{e:#}"),
        Err(_) => "Something went wrong in clanker-p2p.".into(),
    };
    if !env.exception_check().unwrap_or(true) {
        let _ = env.throw_new("java/lang/IllegalStateException", message);
    }
    T::default()
}

/// "key=value" for each, as strings cross over more simply than maps.
fn pairs<'l>(env: &mut JNIEnv<'l>, all: HashMap<String, String>) -> anyhow::Result<jobjectArray> {
    let out = env.new_object_array(all.len() as jint, "java/lang/String", JObject::null())?;
    for (i, (k, v)) in all.into_iter().enumerate() {
        let text = env.new_string(format!("{k}={v}"))?;
        env.set_object_array_element(&out, i as jint, text)?;
    }
    Ok(out.into_raw())
}

struct Array(jobjectArray);
impl Default for Array {
    fn default() -> Self {
        Array(std::ptr::null_mut())
    }
}

#[no_mangle]
pub extern "system" fn Java_expo_modules_clankerhost_P2p_newSecret<'l>(mut env: JNIEnv<'l>, _: JClass<'l>) -> JByteArray<'l> {
    guard(&mut env, |env| Ok(env.byte_array_from_slice(&clanker_p2p::new_secret())?))
}

/// Starts, and returns the id other devices find this one by. `context` is the application's.
#[no_mangle]
pub extern "system" fn Java_expo_modules_clankerhost_P2p_start<'l>(mut env: JNIEnv<'l>, _: JClass<'l>, context: JObject<'l>, secret: JByteArray<'l>, port: jint) -> JString<'l> {
    guard(&mut env, |env| {
        static CONTEXT: Once = Once::new();
        let vm = env.get_java_vm()?.get_java_vm_pointer();
        let app = env.new_global_ref(&context)?;
        CONTEXT.call_once(|| {
            // SAFETY: the JVM outlives this library, and the reference is never let go of.
            unsafe { iroh::dns::install_android_jni_context(vm.cast(), app.as_obj().as_raw().cast()) };
            std::mem::forget(app);
        });
        let secret: [u8; 32] = env.convert_byte_array(&secret)?.try_into().map_err(|_| anyhow::anyhow!("The saved key is damaged."))?;
        stop();
        let node = runtime().block_on(Node::start(secret, port as u16))?;
        let id = node.id();
        *NODE.lock().unwrap_or_else(|e| e.into_inner()) = Some(node);
        Ok(env.new_string(id)?)
    })
}

fn stop() {
    let old = NODE.lock().unwrap_or_else(|e| e.into_inner()).take();
    if let Some(node) = old {
        runtime().block_on(node.stop());
    }
}

#[no_mangle]
pub extern "system" fn Java_expo_modules_clankerhost_P2p_stop<'l>(mut env: JNIEnv<'l>, _: JClass<'l>) {
    guard(&mut env, |_| {
        stop();
        Ok(())
    })
}

#[no_mangle]
pub extern "system" fn Java_expo_modules_clankerhost_P2p_setPeers<'l>(mut env: JNIEnv<'l>, _: JClass<'l>, ids: JObjectArray<'l>) {
    guard(&mut env, |env| {
        let mut all = vec![];
        for i in 0..env.get_array_length(&ids)? {
            let id = JString::from(env.get_object_array_element(&ids, i)?);
            all.push(String::from(env.get_string(&id)?));
        }
        if let Some(node) = node() {
            runtime().block_on(node.set_peers(&all))?;
        }
        Ok(())
    })
}

/// "node id=port" for each device that has a port here.
#[no_mangle]
pub extern "system" fn Java_expo_modules_clankerhost_P2p_ports<'l>(mut env: JNIEnv<'l>, _: JClass<'l>) -> jobjectArray {
    guard(&mut env, |env| {
        let ports = node().map(|n| n.ports()).unwrap_or_default();
        Ok(Array(pairs(env, ports.into_iter().map(|(id, port)| (id, port.to_string())).collect())?))
    })
    .0
}

/// "node id=direct" or "node id=relay" for each device that's connected.
#[no_mangle]
pub extern "system" fn Java_expo_modules_clankerhost_P2p_routes<'l>(mut env: JNIEnv<'l>, _: JClass<'l>) -> jobjectArray {
    guard(&mut env, |env| {
        let routes = node().map(|n| n.routes()).unwrap_or_default();
        Ok(Array(pairs(env, routes.into_iter().map(|(id, r)| (id, r.as_str().to_string())).collect())?))
    })
    .0
}

#[no_mangle]
pub extern "system" fn Java_expo_modules_clankerhost_P2p_networkChanged<'l>(mut env: JNIEnv<'l>, _: JClass<'l>) {
    guard(&mut env, |_| {
        if let Some(node) = node() {
            runtime().spawn(async move { node.network_changed().await });
        }
        Ok(())
    })
}
