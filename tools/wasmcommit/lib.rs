use noid_tx::experimental_object::ObjectOpening;

/// Compute the 32-byte root commitment (address bytes) from a 699-byte opening.
/// Returns 1 on success, 0 on decode failure.
#[no_mangle]
pub extern "C" fn root_from_opening(opening_ptr: *const u8, opening_len: usize, out_ptr: *mut u8) -> i32 {
    let src = unsafe { core::slice::from_raw_parts(opening_ptr, opening_len) };
    let obj = match ObjectOpening::from_bytes(src) {
        Ok(o) => o,
        Err(_) => return 0,
    };
    let root = obj.root();
    let dst = unsafe { core::slice::from_raw_parts_mut(out_ptr, 32) };
    dst.copy_from_slice(&root.0);
    1
}

#[no_mangle]
pub extern "C" fn code_id_from_opening(opening_ptr: *const u8, opening_len: usize, out_ptr: *mut u8) -> i32 {
    let src = unsafe { core::slice::from_raw_parts(opening_ptr, opening_len) };
    let obj = match ObjectOpening::from_bytes(src) {
        Ok(o) => o,
        Err(_) => return 0,
    };
    let code = obj.code_id();
    let dst = unsafe { core::slice::from_raw_parts_mut(out_ptr, 32) };
    dst.copy_from_slice(&code);
    1
}
