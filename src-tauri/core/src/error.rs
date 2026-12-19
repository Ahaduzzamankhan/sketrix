use std::fmt;

/// Error type used across the core crate. Messages are user-presentable.
#[derive(Debug, Clone)]
pub struct CoreError(pub String);

impl CoreError {
    pub fn new(message: impl Into<String>) -> Self {
        CoreError(message.into())
    }
}

impl fmt::Display for CoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for CoreError {}

macro_rules! impl_from {
    ($($t:ty),* $(,)?) => {
        $(impl From<$t> for CoreError {
            fn from(e: $t) -> Self { CoreError(e.to_string()) }
        })*
    };
}

impl_from!(
    std::io::Error,
    serde_json::Error,
    zip::result::ZipError,
    rusqlite::Error,
    lopdf::Error,
    image::ImageError,
    base64::DecodeError,
    std::string::FromUtf8Error,
    std::num::ParseFloatError,
    std::num::ParseIntError,
    std::str::Utf8Error,
    std::array::TryFromSliceError,
);

pub type CoreResult<T> = Result<T, CoreError>;
