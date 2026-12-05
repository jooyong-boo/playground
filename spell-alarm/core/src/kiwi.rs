//! Kiwi C API 직접 연결 (kiwi-rs 는 LGPL 이라 쓰지 않는다, docs/LICENSES.md).
use std::ffi::{CStr, CString, c_char, c_float, c_int, c_void};

type Handle = *mut c_void;

#[repr(C)]
struct AnalyzeOption {
    match_options: c_int,
    blocklist: Handle,
    open_ending: c_int,
    allowed_dialects: c_int,
    dialect_cost: c_float,
    typo_transformer: Handle,
    typo_threshold: c_float,
}

unsafe extern "C" {
    fn kiwi_error() -> *const c_char;
    fn kiwi_builder_init(model_path: *const c_char, num_threads: c_int, options: c_int, dialects: c_int) -> Handle;
    fn kiwi_builder_build(builder: Handle, typos: Handle, typo_cost_threshold: c_float) -> Handle;
    fn kiwi_builder_close(builder: Handle) -> c_int;
    fn kiwi_typo_get_default(set: c_int) -> Handle;
    fn kiwi_typo_prepare(typo: Handle) -> Handle;
    fn kiwi_analyze(kiwi: Handle, text: *const c_char, top_n: c_int, option: AnalyzeOption, pretokenized: Handle) -> Handle;
    fn kiwi_res_size(res: Handle) -> c_int;
    fn kiwi_res_word_num(res: Handle, index: c_int) -> c_int;
    fn kiwi_res_typo_cost(res: Handle, index: c_int, num: c_int) -> c_float;
    fn kiwi_res_close(res: Handle) -> c_int;
    fn kiwi_res_form(res: Handle, index: c_int, num: c_int) -> *const c_char;
    fn kiwi_res_position(res: Handle, index: c_int, num: c_int) -> c_int;
    fn kiwi_res_length(res: Handle, index: c_int, num: c_int) -> c_int;
}

const BUILD_DEFAULT: c_int = 15;
const TYPO_BASIC: c_int = 1;
// kiwipiepy tokenize 기본값: Match.ALL | Z_CODA | OOV_CHR_MODEL
const MATCH_OPTIONS: c_int = 63 | (1 << 23) | (1 << 8);
const DIALECT_COST: c_float = 3.0;
const TYPO_THRESHOLD: c_float = 2.5;

fn last_error() -> String {
    let p = unsafe { kiwi_error() };
    if p.is_null() { "알 수 없는 Kiwi 오류".into() } else { unsafe { CStr::from_ptr(p) }.to_string_lossy().into_owned() }
}

pub struct Kiwi {
    handle: Handle,
    typo: Handle,
}

impl Kiwi {
    pub fn load(model_dir: &str) -> Result<Self, String> {
        let path = CString::new(model_dir).map_err(|e| e.to_string())?;
        let builder = unsafe { kiwi_builder_init(path.as_ptr(), 1, BUILD_DEFAULT, 0) };
        if builder.is_null() {
            return Err(last_error());
        }
        let handle = unsafe { kiwi_builder_build(builder, std::ptr::null_mut(), 0.0) };
        unsafe { kiwi_builder_close(builder) };
        if handle.is_null() {
            return Err(last_error());
        }
        // ponytail: 기본 오타표·준비된 교정기와 Kiwi 핸들은 프로세스 끝까지 쓰므로 해제하지 않는다
        let typo = unsafe { kiwi_typo_prepare(kiwi_typo_get_default(TYPO_BASIC)) };
        if typo.is_null() {
            return Err(last_error());
        }
        Ok(Self { handle, typo })
    }

    /// 오타 교정 비용이 있는 형태소가 하나라도 있으면 오류.
    pub fn has_typo(&self, text: &str) -> Result<bool, String> {
        Ok(!self.typos(text)?.is_empty())
    }

    /// 오타 교정 비용이 있는 형태소들의 (UTF-16 위치, 길이, 고친 형태)
    pub fn typos(&self, text: &str) -> Result<Vec<(usize, usize, String)>, String> {
        let c = CString::new(text).map_err(|e| e.to_string())?;
        let option = AnalyzeOption {
            match_options: MATCH_OPTIONS,
            blocklist: std::ptr::null_mut(),
            open_ending: 0,
            allowed_dialects: 0,
            dialect_cost: DIALECT_COST,
            typo_transformer: self.typo,
            typo_threshold: TYPO_THRESHOLD,
        };
        let res = unsafe { kiwi_analyze(self.handle, c.as_ptr(), 1, option, std::ptr::null_mut()) };
        if res.is_null() {
            return Err(last_error());
        }
        let mut out = Vec::new();
        if unsafe { kiwi_res_size(res) } > 0 {
            for j in 0..unsafe { kiwi_res_word_num(res, 0) } {
                if unsafe { kiwi_res_typo_cost(res, 0, j) } <= 0.0 {
                    continue;
                }
                let form = unsafe { kiwi_res_form(res, 0, j) };
                let form = if form.is_null() { String::new() } else { unsafe { CStr::from_ptr(form) }.to_string_lossy().into_owned() };
                let (pos, len) = unsafe { (kiwi_res_position(res, 0, j), kiwi_res_length(res, 0, j)) };
                out.push((pos.max(0) as usize, len.max(0) as usize, form));
            }
        }
        unsafe { kiwi_res_close(res) };
        Ok(out)
    }
}
