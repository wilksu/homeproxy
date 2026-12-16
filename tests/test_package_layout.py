"""Run staging with fake packagers/translators: no package build or compilation."""
import json,os,pathlib,shutil,subprocess,tempfile,unittest
ROOT=pathlib.Path(__file__).resolve().parents[1]
class PackageLayoutTests(unittest.TestCase):
 def test_main_and_translation_are_separate(self):
  for manager in ['apk','ipk']:
   with self.subTest(manager=manager),tempfile.TemporaryDirectory() as tmp:
    p=pathlib.Path(tmp);repo=p/'repo';repo.mkdir();(repo/'.github').mkdir()
    for name in ['root','htdocs','po','scripts'] :shutil.copytree(ROOT/name,repo/name)
    for name in ['Makefile','pairing.mk']:shutil.copy(ROOT/name,repo/name)
    shutil.copy(ROOT/'.github/build-ipk.sh',repo/'.github/build-ipk.sh')
    bin=p/'bin';bin.mkdir();capture=p/'capture';capture.mkdir()
    fake='''#!/usr/bin/env python3
import sys,os,pathlib,shutil,json
name=pathlib.Path(sys.argv[0]).name;a=sys.argv[1:];out=pathlib.Path(os.environ['CAPTURE'])
if name=='po2lmo':pathlib.Path(a[1]).write_text('FAKE TRANSLATION');sys.exit()
if name=='apk':
 src=pathlib.Path(a[a.index('--files')+1]);dest=pathlib.Path(a[a.index('--output')+1])
else:
 src=pathlib.Path(a[-2]);control=(src/'CONTROL/control').read_text();fields=dict(x.split(': ',1) for x in control.splitlines() if ': ' in x);dest=pathlib.Path(a[-1])/(fields['Package']+'_'+fields['Version']+'_all.ipk')
shutil.copytree(src,out/src.name);(out/(src.name+'.args')).write_text(json.dumps(a));dest.touch()
'''
    for name in ['apk','ipkg-build','po2lmo']:(bin/name).write_text(fake);(bin/name).chmod(0o755)
    env={**os.environ,'PATH':str(bin)+':'+os.environ['PATH'],'CAPTURE':str(capture),'PKG_VERSION':'2026.09.12'}
    if manager=='apk':
     key=p/'signing.pem';key.write_text('test key')
     env['APK_SIGNING_KEY_FILE']=str(key)
    r=subprocess.run(['bash',str(repo/'.github/build-ipk.sh'),manager,'release'],cwd=ROOT,env=env,capture_output=True,text=True)
    self.assertEqual(r.returncode,0,r.stderr)
    main=capture/'luci-app-sfo';lang=capture/'luci-i18n-sfo-zh-cn'
    self.assertTrue(main.exists());self.assertTrue(lang.exists())
    self.assertFalse(list(main.rglob('*.lmo')))
    resources=main/'etc/sfo/resources'
    self.assertEqual({f.name for f in resources.iterdir()},{'cn.srs','geosite-gfw.srs','geosite-geolocation-cn.srs','seeds.json'})
    self.assertTrue((lang/'usr/lib/lua/luci/i18n/sfo.zh-cn.lmo').exists())
    self.assertFalse((lang/'etc/config/sfo').exists())
    self.assertTrue((main/'usr/share/ucode/sfo_certificates.uc').is_file())
    self.assertTrue((main/'usr/share/ucode/sfo.uc').is_file())
    self.assertFalse((main/'etc/sfo/scripts/sfo.uc').exists())
    self.assertFalse(any('homeproxy' in str(path.relative_to(main)) for path in main.rglob('*')))
    self.assertTrue(os.access(main/'etc/sfo/scripts/update_subscriptions_ui.sh',os.X_OK))
    self.assertIn('luci.languages.zh_cn',(lang/'etc/uci-defaults/luci-i18n-sfo-zh-cn').read_text())
    self.assertEqual(len(list((repo/'.github').glob('*.'+manager))),2)
    if manager=='apk':
     self.assertTrue((repo/'.github/luci-app-sfo-2026.09.12.apk').exists())
     self.assertTrue((repo/'.github/luci-i18n-sfo-zh-cn-2026.09.12.apk').exists())
     args=json.loads((capture/'luci-app-sfo.args').read_text())
     self.assertEqual(args[args.index('--sign-key')+1],str(key))
     self.assertIn('--xattrs=no',args)
     deps=next(a for a in args if a.startswith('depends:')).removeprefix('depends:').split()
     compat=json.loads((ROOT/'root/usr/share/sfo/compat.json').read_text())
     self.assertEqual(set(deps),{'libc','sing-box>='+compat['core_min_version'],'sing-box<'+compat['core_max_version'],'curl','flock','libcap-bin','openssl-util','bind-dig','firewall4','kmod-nft-tproxy','ucode-mod-digest'})
     for dependency in ['openssl-util','flock','libcap-bin']:self.assertIn(dependency,deps)
     self.assertFalse(any('luci-app-homeproxy' in a for a in deps))
     lang_args=json.loads((capture/'luci-i18n-sfo-zh-cn.args').read_text());self.assertIn('depends:luci-app-sfo',lang_args);self.assertFalse(any('luci-app-homeproxy' in a for a in lang_args))
    else:
     self.assertTrue((repo/'.github/luci-app-sfo_2026.09.12_all.ipk').exists())
     self.assertTrue((repo/'.github/luci-i18n-sfo-zh-cn_2026.09.12_all.ipk').exists())
     metadata=(main/'CONTROL/control').read_text()
     compat=json.loads((ROOT/'root/usr/share/sfo/compat.json').read_text())
     for dependency in ['openssl-util','flock','libcap-bin',f"sing-box (>= {compat['core_min_version']})",f"sing-box (<< {compat['core_max_version']})"]:self.assertIn(dependency,metadata)
     self.assertEqual([line for line in metadata.splitlines() if line.startswith('Conflicts:')],[]);self.assertNotIn('Conflicts:',(lang/'CONTROL/control').read_text())
    self.assertIn('+openssl-util',(ROOT/'Makefile').read_text())

 def test_sdk_metadata_keeps_conflict_on_app_and_names_translation_independent_of_checkout(self):
  # Model LuCI's actual package/default expansion; no SDK build or packager runs.
  with tempfile.TemporaryDirectory() as tmp:
   sdk=pathlib.Path(tmp);(sdk/'include').mkdir();(sdk/'feeds/luci').mkdir(parents=True)
   (sdk/'rules.mk').write_text('INCLUDE_DIR:=$(TOPDIR)/include\n')
   (sdk/'include/package-defaults.mk').write_text("""define Package/Default
CONFLICTS:=
DEPENDS:=
EXTRA_DEPENDS:=
endef
""")
   (sdk/'include/package.mk').write_text("""include $(INCLUDE_DIR)/package-defaults.mk
define BuildPackage
$(eval $(Package/Default))
$(eval $(Package/$(1)))
$(info META|$(1)|$(TITLE)|$(CONFLICTS)|$(EXTRA_DEPENDS)|$(DEPENDS)|$(strip $(Package/$(1)/conffiles)))
endef
""")
   (sdk/'feeds/luci/luci.mk').write_text("""LUCI_NAME?=$(notdir ${CURDIR})
LUCI_BASENAME?=$(patsubst luci-app-%,%,$(LUCI_NAME))
include $(INCLUDE_DIR)/package.mk
define Package/$(PKG_NAME)
TITLE:=$(LUCI_TITLE)
DEPENDS:=$(LUCI_DEPENDS)
EXTRA_DEPENDS:=$(LUCI_EXTRA_DEPENDS)
endef
$(eval $(call BuildPackage,$(PKG_NAME)))
define Package/luci-i18n-$(LUCI_BASENAME)-zh-cn
TITLE:=Chinese translation
DEPENDS:=$(PKG_NAME)
endef
$(eval $(call BuildPackage,luci-i18n-$(LUCI_BASENAME)-zh-cn))
""")
   result=subprocess.run(['make','-s','-f',str(ROOT/'Makefile'),'TOPDIR='+str(sdk),'--eval=all:;@true','all'],cwd=ROOT,capture_output=True,text=True)
   self.assertEqual(result.returncode,0,result.stderr)
   rows={row.split('|')[1]:row.split('|')[2:] for row in result.stdout.splitlines() if row.startswith('META|')}
   app=rows['luci-app-sfo'];self.assertEqual(app[0],'SFO (Sing-box for OpenWrt)');self.assertEqual(app[1],'');self.assertEqual(app[2],'sing-box (>=1.14.0), sing-box (<<1.15.0)')
   for name in ['sing-box','curl','flock','libcap-bin','openssl-util','bind-dig','firewall4','kmod-nft-tproxy','ucode-mod-digest']:self.assertIn('+'+name,app[3].split())
   self.assertEqual(set(app[4].split()),{'/etc/config/sfo','/etc/sfo/api.secret','/etc/sfo/tailscale/','/etc/sfo/certs/','/etc/sfo/cache/'})
   translation=rows['luci-i18n-sfo-zh-cn'];self.assertEqual(translation[1:4],['','','luci-app-sfo'])
