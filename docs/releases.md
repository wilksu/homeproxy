# Releases and signed APK feed

> SFO release recipe documentation. Stage 3 does not publish a release or install a package. The GitHub repository URL remains the existing source location; application assets and the public-key filename use SFO.

Version tags matching `vYYYY.MM.DD` run the complete release workflow. A release
is created only after the JavaScript and Python tests, standalone package build,
package signing, index generation, and signature verification all succeed.

The release contains:

- `luci-app-sfo` and Simplified Chinese APK/IPK packages;
- a signed `packages.adb` APK repository index;
- the public signing key and `SHA256SUMS`.

## First installation on ImmortalWrt 25.12

The public key fingerprint is:

```text
SHA256:d4f8ae549d80c9ab147309dfe8b44716a1f997aed528aa4d4ddade988be3252a
```

Install the key once and configure the stable feed URL:

```sh
wget -O /etc/apk/keys/sfo-apk.pem \
  https://github.com/wilksu/homeproxy/releases/latest/download/sfo-apk.pem

echo 'https://github.com/wilksu/homeproxy/releases/latest/download/packages.adb' \
  > /etc/apk/repositories.d/sfo.list

apk update
apk add luci-app-sfo luci-i18n-sfo-zh-cn
```

The release does not contain sing-box. Any compatible `sing-box` package in `>=1.14.0` and `<1.15.0` (the paired release is **1.14.6-r1**) must already be installed or available from another configured repository.
After the key and feed have been installed, SFO appears as a normal
trusted package; apk resolves the remaining dependencies from configured feeds.

The LuCI package manager always shows a generic warning for a manually pasted
URL or uploaded package, regardless of its signature. Installing by package name
from the configured feed avoids that generic warning and retains signature
verification.

## Paired core releases

The sing-box core has a separate, low-frequency release workflow. A push to
`master` that changes `core_package_version` in
`root/usr/share/sfo/compat.json` automatically builds the default
`aarch64_cortex-a53` and `x86_64` packages. Changes to other compatibility
metadata do not create a core release.

Maintainers can also run `Build and release paired sing-box core` manually and
select any combination of A53, x86-64, generic ARM64, and Cortex-A72. A manual
run can add a previously unbuilt architecture to the same
`core-v<package-version>` release, but it refuses to overwrite an existing
asset. Core releases are never marked as the repository's latest application
release.

The workflow verifies the pinned upstream source archive and follows sing-box's
normal Linux release model: a static `CGO_ENABLED=0` Go build with pinned tags
and linker flags. It does not download an OpenWrt or ImmortalWrt SDK. The APK
contains sing-box only; dependencies remain metadata constraints resolved from
the router's configured official repositories during installation.

The resulting APK is signed with the SFO key, then its package metadata,
build tags and native API symbols are checked before publishing an
architecture-qualified APK, SHA256 file and provenance JSON. Manual runs can
disable publishing for safe validation on `dev`.

This core APK is not tied to an OpenWrt SDK, C library, or compiler release: the
binary is statically linked and the target baseline is recorded per CPU
architecture. It is still an APK v3 package, so it targets OpenWrt/ImmortalWrt
releases using `apk-tools`; older `opkg` releases need an IPK instead. The core
package declares but does not bundle system dependencies such as `ca-bundle`
and `kmod-tun`. Those packages are resolved from the repositories configured on
the router. A future distribution update only needs repository changes here if
APK metadata/schema or dependency package names become incompatible.

## Maintainer release process

1. Ensure `master` is green and points to the intended release commit.
2. Push a tag such as `v2026.09.12`.
3. The `Tagged signed SFO release` workflow creates the GitHub Release only after
   the complete build and verification pipeline succeeds.

The private EC P-256 key is stored only in the repository Actions secret named
`APK_SIGNING_KEY`. Never commit or upload it as an artifact.
