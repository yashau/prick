//! TLS configuration.
//!
//! # rustls and aws-lc-rs, never OpenSSL
//!
//! `deny.toml` bans `openssl`, `openssl-sys`, `native-tls` and `hyper-tls`
//! outright, and `reqwest` is pulled in with `default-features = false` so
//! nothing can re-enable them transitively. A dynamically linked `libssl` would
//! defeat the point of shipping a static binary, and every target would need
//! its own vendored source tree and set of environment variables.
//!
//! The cryptography is `aws-lc-rs`, because it implements ML-KEM: every
//! handshake offers the hybrid `X25519MLKEM768` key exchange first, so traffic
//! to a server that supports it cannot be decrypted later by an attacker who
//! records it now and gains a quantum computer afterwards. The cost is a C
//! build: `aws-lc-sys` compiles AWS-LC with the target's C compiler on every
//! release target, statically linked, so the shipped binary still depends on
//! no system library.
//!
//! # Why the provider is installed explicitly
//!
//! `rustls` resolves its cryptographic provider from a **process-global**
//! default. When exactly one provider feature is enabled the default is
//! implied, but that is a property of the whole dependency graph, not of this
//! crate: a transitive dependency that enables a second provider such as
//! `ring` silently changes which implementation every TLS handshake in the
//! process uses, and nothing fails to compile.
//!
//! [`install_crypto_provider`] therefore installs `aws-lc-rs` by name at
//! startup. After it has run, the answer to "which cryptography is this binary
//! using" is a line of code rather than an inference over the lock file.
//!
//! # The platform verifier
//!
//! Certificate roots come from the operating system, not from a bundle
//! compiled into the binary. On a corporate network that terminates TLS at a
//! proxy, the proxy's certificate authority is installed in the OS trust store
//! and nowhere else, so a binary with a baked-in root set fails every request
//! with an error that reads like the server is broken. This is the difference
//! between `prk` working on a managed laptop and not.

use std::sync::OnceLock;

use prick_core::classify::ErrorKind;
use rustls::ClientConfig;
use rustls_platform_verifier::ConfigVerifierExt as _;

use crate::error::ApiError;

/// ALPN protocols offered, in preference order.
const ALPN: [&[u8]; 2] = [b"h2", b"http/1.1"];

/// Installs `aws-lc-rs` as the process-wide `rustls` cryptographic provider.
///
/// Idempotent, and safe to call from anywhere. If a provider is already
/// installed -- which happens when a library got there first -- the existing
/// one is left alone rather than the call failing: replacing a provider mid
/// process is not something `rustls` supports, and refusing to run would be a
/// worse outcome than using the provider that is already there.
pub fn install_crypto_provider() {
    static INSTALLED: OnceLock<()> = OnceLock::new();
    INSTALLED.get_or_init(|| {
        // The error case carries the provider that was already installed.
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    });
}

/// Builds the `rustls` client configuration used by every request.
///
/// # Errors
///
/// Returns [`ErrorKind::TlsFailure`] if the platform's trust store cannot be
/// read, which is a real and diagnosable state -- an empty or unreadable
/// certificate store on a locked-down machine.
pub fn client_config() -> Result<ClientConfig, ApiError> {
    install_crypto_provider();

    let mut config = ClientConfig::with_platform_verifier().map_err(|err| {
        ApiError::new(
            ErrorKind::TlsFailure,
            format!("could not read the operating system's certificate store: {err}"),
        )
    })?;
    config.alpn_protocols = ALPN.iter().map(|protocol| protocol.to_vec()).collect();
    Ok(config)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_provider_installs_and_installing_twice_is_a_no_op() {
        install_crypto_provider();
        install_crypto_provider();
        assert!(
            rustls::crypto::CryptoProvider::get_default().is_some(),
            "no cryptographic provider was installed"
        );
    }

    #[test]
    fn the_platform_trust_store_is_usable() {
        // A failure here is a genuine finding rather than a flaky test: it
        // means this machine's certificate store cannot be read, and every
        // request would fail with a TLS error.
        let config = client_config().expect("the platform trust store must be readable");
        assert_eq!(config.alpn_protocols, vec![b"h2".to_vec(), b"http/1.1".to_vec()]);
    }

    #[test]
    fn the_post_quantum_hybrid_is_offered_first() {
        // A client sends a key share for its first group, so the order is the
        // property: with X25519MLKEM768 first, a handshake with a server that
        // supports it is protected against later decryption by a quantum
        // computer, and a server that does not falls back to X25519.
        let config = client_config().expect("the platform trust store must be readable");
        let groups: Vec<_> =
            config.crypto_provider().kx_groups.iter().map(|group| group.name()).collect();
        assert_eq!(
            groups.first(),
            Some(&rustls::NamedGroup::X25519MLKEM768),
            "the hybrid post-quantum group must lead the offer, got {groups:?}"
        );
        assert!(
            groups.contains(&rustls::NamedGroup::X25519),
            "classical X25519 must remain on offer for servers without the hybrid, got {groups:?}"
        );
    }

    #[test]
    fn http2_is_offered_before_http11() {
        assert_eq!(ALPN[0], b"h2");
    }
}
