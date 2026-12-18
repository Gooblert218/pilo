//! Synchronous C boundary for the on-device Swift client.
use crate::Engine;
use std::{
    ffi::{CStr, CString, c_char},
    sync::RwLock,
};

static ENGINE: RwLock<Option<Engine>> = RwLock::new(None);

fn install(bytes: &[u8]) -> bool {
    let Ok(engine) = Engine::load(bytes) else {
        return false;
    };
    let Ok(mut slot) = ENGINE.write() else {
        return false;
    };
    *slot = Some(engine);
    true
}

// The browser worker owns a single Wasm instance per region. It allocates an
// input, copies UTF-8 bytes into linear memory, and transfers ownership back.
#[cfg(target_arch = "wasm32")]
#[unsafe(no_mangle)]
pub extern "C" fn pilo_alloc(len: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; len].into_boxed_slice()).cast()
}

#[cfg(target_arch = "wasm32")]
#[unsafe(no_mangle)]
unsafe extern "C" fn pilo_init(data: *mut u8, len: usize) -> bool {
    let bytes = unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(data, len)) };
    install(&bytes)
}

/// # Safety
/// Pass a valid, null-terminated UTF-8 path to the bundled region.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pilo_load(path: *const c_char) -> bool {
    let Ok(path) = unsafe { CStr::from_ptr(path) }.to_str() else {
        return false;
    };
    let Ok(bytes) = std::fs::read(path) else {
        return false;
    };
    install(&bytes)
}

/// # Safety
/// Pass valid, null-terminated JSON. Free the returned string with pilo_free.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pilo_request(input: *const c_char) -> *mut c_char {
    let input = unsafe { CStr::from_ptr(input) }.to_string_lossy();
    let guard = ENGINE.read().ok();
    let result = guard
        .as_deref()
        .and_then(Option::as_ref)
        .ok_or("Map unavailable".to_owned())
        .and_then(|e| e.request(&input));
    let value = result.unwrap_or_else(|error| serde_json::json!({ "error": error }));
    CString::new(value.to_string()).unwrap().into_raw()
}

/// # Safety
/// Pass an unfreed pointer returned by pilo_request exactly once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pilo_free(text: *mut c_char) {
    drop(unsafe { CString::from_raw(text) });
}
