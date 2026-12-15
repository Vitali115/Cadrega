//! Desktop launch, window restoration and broker wake/network notifications.
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub(crate) use macos::{BrokerWatch, desktop_launch, restore_window};

#[cfg(not(target_os = "macos"))]
mod stub;
#[cfg(not(target_os = "macos"))]
pub(crate) use stub::{BrokerWatch, desktop_launch, restore_window};

pub(crate) mod keychain;
pub(crate) mod openers;
