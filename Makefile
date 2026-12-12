# SPDX-License-Identifier: GPL-2.0-only
#
# Copyright (C) 2022-2023 ImmortalWrt.org

include $(TOPDIR)/rules.mk
include $(CURDIR)/pairing.mk

LUCI_TITLE:=The modern ImmortalWrt proxy platform for ARM64/AMD64
LUCI_PKGARCH:=all
LUCI_DEPENDS:= \
	+sing-box \
	+curl \
	+flock \
	+libcap-bin \
	+openssl-util \
	+bind-dig \
	+firewall4 \
	+kmod-nft-tproxy \
	+ucode-mod-digest

LUCI_EXTRA_DEPENDS:=sing-box (=$(HP_CORE_PACKAGE_VERSION))

PKG_NAME:=luci-app-homeproxy

define Package/luci-app-homeproxy/conffiles
/etc/config/homeproxy
/etc/homeproxy/api.secret
/etc/homeproxy/tailscale/
/etc/homeproxy/certs/
/etc/homeproxy/cache/
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
