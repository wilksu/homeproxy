# SPDX-License-Identifier: GPL-2.0-only
#
# Copyright (C) 2022-2023 ImmortalWrt.org

include $(TOPDIR)/rules.mk
include $(CURDIR)/pairing.mk

LUCI_NAME:=luci-app-sfo
LUCI_TITLE:=SFO (Sing-box for OpenWrt)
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

LUCI_EXTRA_DEPENDS:=sing-box (=$(SFO_CORE_PACKAGE_VERSION))

PKG_NAME:=luci-app-sfo
CONFLICTS:=luci-app-homeproxy

define Package/luci-app-sfo/conffiles
/etc/config/sfo
/etc/sfo/api.secret
/etc/sfo/tailscale/
/etc/sfo/certs/
/etc/sfo/cache/
endef

# LuCI 25.12 resets package defaults and does not forward a top-level CONFLICTS.
# Scope this default to the application, leaving optional translations independent.
include $(INCLUDE_DIR)/package-defaults.mk
SFO_APP_CONFLICTS:=$(CONFLICTS)
SFO_PACKAGE_DEFAULT:=$(value Package/Default)
override define Package/Default
$(SFO_PACKAGE_DEFAULT)
  CONFLICTS:=$(if $(filter luci-app-sfo,$(1)),$(SFO_APP_CONFLICTS))
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
